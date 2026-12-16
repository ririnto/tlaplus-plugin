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
        elif $history[-1].conclusion != "success" or length == 0
          or max_by(.id).attempt != $history[-1].run_attempt or max_by(.id).expired != false
        then error("Missing current successful upload for \($name)")
        else max_by(.id) end
    end;

[.[] | .jobs[]?] as $jobs
| [.[] | select(has("artifacts"))] as $pages
| [$pages[].artifacts[]] as $uploads
| ($matrix[0].include | map(.platform) | sort) as $platforms
| ($phase == "preflight") as $preflight
| ($phase == "recover" and ($ARGS.named.workflow | contains("name: npm-stage"))) as $stage
| ($ARGS.named.event == "push" or ($phase == "recover" and ($ARGS.named.workflow | contains("publish_runtime:")))) as $main
| (if $main then ["main"] else $platforms end) as $targets
| ($targets | map("npm-package-" + .) + ["npm-release"] + (if $stage then ["npm-stage"] else [] end)) as $allowed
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
    select_upload($jobs; "npm-release"; "Verify release tarballs"; $preflight),
    (if $stage then select_upload($jobs; "npm-stage"; "Submit the verified npm tarballs for approval"; false) else empty end)]
| if $preflight then "ids=\(map(.id) | join(","))"
  else .[] | [.name, .id, (.digest | ltrimstr("sha256:"))] | @tsv end
