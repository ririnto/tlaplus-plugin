def build($jobs; $platform):
  "Build and check release packages / Native package (\($platform))" as $name
  | [$jobs[] | select(.name == $name)]
  | group_by(.run_attempt) | last
  | if length == 1 and (.[0] |
      (.run_id | tostring) == $ENV.GITHUB_RUN_ID and .head_sha == $ENV.GITHUB_SHA
      and (.run_attempt | type == "number" and . >= 1 and . <= ($ENV.GITHUB_RUN_ATTEMPT | tonumber))
      and .status == "completed" and .conclusion == "success")
    then .[0] else error("Expected one successful latest build for \($platform)") end;

.[-1] as $run
| [.[:-1][].jobs[]] as $jobs
| $matrix[0].include | map(.platform) as $platforms
| if ($platforms | unique | length) != 7 or ($platforms | length) != 7
    or $run.total_count != 7 or ($run.artifacts | map(.id) | unique | length) != 7
    or ($run.artifacts | map(.name) | sort) != ($platforms | map("npm-package-" + .) | sort)
  then error("Expected exactly the seven native package artifacts") end
| $run.artifacts | map(
    .name as $name
    | build($jobs; $name | ltrimstr("npm-package-")) as $job
    | if .expired == false and (.id | type == "number" and . > 0 and . == floor)
        and (.workflow_run.id | tostring) == $ENV.GITHUB_RUN_ID
        and .workflow_run.head_sha == $ENV.GITHUB_SHA and .workflow_run.head_branch == $ENV.GITHUB_REF_NAME
        and (.digest | test("^sha256:[0-9a-f]{64}$"))
        and (.created_at | fromdateiso8601) >= ($job.started_at | fromdateiso8601)
        and (.created_at | fromdateiso8601) <= ($job.completed_at | fromdateiso8601)
      then .id else error("Invalid or stale artifact \($name)") end)
| "ids=\(join(","))"
