"https://github.com/ririnto/tlaplus-plugin" as $repo
| "refs/tags/\($manifest.gitTag)" as $ref
| "https://slsa.dev/provenance/v1" as $type
| if length != 1 or .[0].invalid != [] or .[0].missing != []
    or (.[0].verified | map(.name) | sort) != ($expected | map(.name) | sort)
  then error("Expected verified registry signatures and attestations for every package") end
| .[0].verified[]
| .name as $name
| ($expected[] | select(.name == $name) | .sha512) as $sha512
| [.attestationBundles[] | select(.predicateType == $type) | .bundle] as $bundles
| ($bundles[0].dsseEnvelope.payload | @base64d | fromjson) as $proof
| $proof.predicate.buildDefinition as $build
| $proof.predicate.runDetails.metadata.invocationId as $invocation
| if .version == $manifest.version and .registry == "https://registry.npmjs.org/"
    and ($bundles | length) == 1 and $proof._type == "https://in-toto.io/Statement/v1" and $proof.predicateType == $type
    and $proof.subject == [{name: ("pkg:npm/%40" + ($name | ltrimstr("@")) + "@" + $manifest.version), digest: {sha512: $sha512}}]
    and $build.externalParameters.workflow == {ref: $ref, repository: $repo, path: ".github/workflows/publish.yaml"}
    and $build.internalParameters.github.event_name == "push"
    and $build.resolvedDependencies == [{uri: "git+\($repo)@\($ref)", digest: {gitCommit:$manifest.commit}}]
    and ($invocation | startswith($repo + "/actions/runs/"))
    and (($invocation | ltrimstr($repo + "/actions/runs/") | capture("^(?<run>[1-9][0-9]*)/attempts/[1-9][0-9]*$").run
      // error("Invalid provenance invocation")) as $run | $runId == "" or $run == $runId)
  then [$name, $bundles[0].verificationMaterial.certificate.rawBytes] | @tsv
  else error("Unexpected provenance for \($name)") end
