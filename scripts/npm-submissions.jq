map(select(.state == "submitted")) as $submitted
| ($submitted | map({name, tarball, integrity, shasum})) == $manifest.packages
  and ($submitted | all(.version == $manifest.version and (.stageId | type == "string")))
  and ($submitted | map(.stageId) | unique | length) == ($manifest.packages | length)
