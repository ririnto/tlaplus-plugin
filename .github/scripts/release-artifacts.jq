def select_upload($jobs; $name; $job; $prior):
  [.[] | select(.name == $name)] as $uploads
  | [$jobs[] | select(.name == $job)] | sort_by(.run_attempt) as $history
  | if $prior and ($uploads | length) == 0 then empty
    elif ($history | length) == 0
      or ($history | group_by(.run_attempt) | any(length != 1))
      or ($history | any((.run_id | tostring) != $id or .head_sha != $commit
        or (.run_attempt | type != "number" or . < 1 or . > $attempt)))
    then error("Invalid job history for \($name)")
    else
      $uploads | map(
        (.created_at | fromdateiso8601) as $time
        | [$history[] | select(.status == "completed" and
            (($prior | not) or .run_attempt < $attempt) and
            (.started_at | fromdateiso8601) <= $time and $time <= (.completed_at | fromdateiso8601))]
        as $matches
        | if ($matches | unique_by(.started_at, .completed_at, .conclusion) | length) != 1
          then error("Ambiguous or untracked upload for \($name)")
          else . + {attempt: $matches[-1].run_attempt} end)
      | if group_by(.attempt) | any(length != 1) then error("Duplicate upload for \($name)")
        elif $prior then empty
        else max_by(.attempt) as $current
        | if $history[-1].conclusion != "success"
          or $current.attempt != $history[-1].run_attempt or $current.expired != false
        then error("Missing current successful upload for \($name)")
        else $current end end
    end;

[.[] | .jobs[]?] as $jobs
| [.[] | select(has("artifacts"))] as $pages
| [$pages[].artifacts[]] as $uploads
| ($matrix[0].include | map(.platform) | sort) as $platforms
| ($phase == "preflight") as $preflight
| ($ARGS.named.event == "push" or $phase == "recover") as $main
| (if $main then ["main"] else $platforms end) as $targets
| (if $main and ($preflight or any($uploads[]; .name | startswith("npm-build-"))
                 or any($jobs[]; .name | startswith("Build and check release packages / Build client (")))
   then ["cli", "mcp"] + (if $preflight or any($jobs[]; .name == "Build and check release packages / Build client (root)")
     or any($uploads[]; .name == "npm-build-root") then ["root"] else [] end)
   else [] end) as $clients
| (($targets | map("npm-package-" + .)) + ($clients | map("npm-build-" + .)) + ["npm-release"]) as $allowed
| if ($platforms | unique | length) != 7 or ($platforms | length) != 7
    or ($pages | length) == 0 or ($pages | any(.total_count != ($uploads | length)))
    or ($uploads | map(.id) | unique | length) != ($uploads | length)
    or ($uploads | any(.name as $name | ($allowed | index($name)) == null
      or (.id | type != "number" or . <= 0 or . != floor)
      or (.workflow_run.id | tostring) != $id or .workflow_run.head_sha != $commit
      or .workflow_run.head_branch != $tag or (.digest | test("^sha256:[0-9a-f]{64}$") | not)))
  then error("Incomplete or unexpected artifact inventory") end
| $uploads
| [($targets[] as $platform
      | select_upload($jobs; "npm-package-\($platform)"; (if $main then "Build and check release packages / Check the MCP server with the published engine" else "Build and check release packages / Native package (\($platform))" end); false)),
    ($clients[] as $client
      | select_upload($jobs; "npm-build-\($client)"; "Build and check release packages / Build client (\($client))"; false)),
    select_upload($jobs; "npm-release"; "Verify release tarballs"; $preflight)]
| if $preflight then "ids=\(map(.id) | join(","))"
  else .[] | [.name, .id, (.digest | ltrimstr("sha256:"))] | @tsv end
