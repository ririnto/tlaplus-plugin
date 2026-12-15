if length != 1 then error("Expected one artifact inventory") end
| .[0]
| ($matrix[0].include | map("npm-package-" + .platform) + ["npm-release"]
    + (if $workflow | contains("name: npm-stage") then ["npm-stage"] else [] end) | sort) as $required
| if .total_count == (.artifacts | length) and (.artifacts | map(.name) | sort) == $required
    and (.artifacts | map(.id) | unique | length) == .total_count
    and (.artifacts | all(
      .expired == false and (.id | type == "number" and . > 0 and . == floor)
      and (.workflow_run.id | tostring) == $id
      and .workflow_run.head_sha == $commit and .workflow_run.head_branch == $tag
      and (.digest | type == "string" and test("^sha256:[0-9a-f]{64}$"))
    ))
  then .artifacts[] | [.name, .id, (.digest | ltrimstr("sha256:"))] | @tsv
  else error("Missing, expired or unexpected release artifacts")
  end
