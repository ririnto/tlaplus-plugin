"https://github.com/ririnto/tlaplus-plugin" as $repo
| (if $manifest.gitTag == null then "refs/heads/main" else "refs/tags/\($manifest.gitTag)" end) as $ref
| "https://slsa.dev/provenance/v1" as $type
| if length != 1 or .[0].invalid != [] or .[0].missing != []
    or (.[0].verified | map(.name) | sort) != ($expected | map(.name) | sort)
  then error("Expected verified registry signatures and attestations for every package") end
| [.[0].verified[]
| .name as $name
| ($expected[] | select(.name == $name) | .sha512) as $sha512
| [.attestationBundles[] | select(.predicateType == $type) | .bundle] as $bundles
| ($bundles[0].dsseEnvelope.payload | @base64d | fromjson) as $proof
| $proof.predicate.buildDefinition as $build
| $proof.predicate.runDetails.metadata.invocationId as $invocation
| $build.resolvedDependencies[0].digest.gitCommit as $commit
| if .version == $manifest.version and .registry == "https://registry.npmjs.org/"
    and ($bundles | length) == 1 and $proof._type == "https://in-toto.io/Statement/v1" and $proof.predicateType == $type
    and $proof.subject == [{name: ("pkg:npm/" + ($name | sub("^@"; "%40")) + "@" + $manifest.version), digest: {sha512: $sha512}}]
    and $build.externalParameters.workflow == {ref: $ref, repository: $repo, path: ".github/workflows/publish.yaml"}
    and $build.internalParameters.github.event_name == (if $manifest.gitTag == null then "workflow_dispatch" else "push" end)
    and ($commit | test("^[a-f0-9]{40}$")) and ($manifest.commit == null or $manifest.commit == $commit)
    and $build.resolvedDependencies == [{uri: "git+\($repo)@\($ref)", digest: {gitCommit:$commit}}]
    and ($invocation | startswith($repo + "/actions/runs/"))
    and (($invocation | ltrimstr($repo + "/actions/runs/") | capture("^(?<run>[1-9][0-9]*)/attempts/[1-9][0-9]*$").run
      // error("Invalid provenance invocation")) as $run | $runId == "" or $run == $runId)
  then {commit:$commit, run:($invocation | split("/attempts/")[0]), name:$name, cert:$bundles[0].verificationMaterial.certificate.rawBytes}
  else error("Unexpected provenance for \($name)") end]
| if (unique_by(.commit, .run) | length) != 1 then error("Mixed publication sources") end
| .[] | [.name, .cert] | @tsv
