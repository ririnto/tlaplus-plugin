def rank:
  (capture("^(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)-(?<year>[1-9][0-9]{3})\\.(?<month>[1-9][0-9]?)\\.(?<day>[1-9][0-9]?)\\.(?<sequence>[1-9][0-9]*)$")
   // error("Unrecognized release version"))
  | [(.year | tonumber), ((.month | tonumber) - 1), (.day | tonumber)] as $date
  | if (($date + [0,0,0,0,0]) | mktime | gmtime | .[:3]) == $date
    then $date + [(.sequence | tonumber)]
    else error("Invalid release date") end;

if length != 2 or .[1] != 200 then error("Expected one successful registry response") end
| .[0]
| $manifest.version as $version
| $manifest.holdingTag as $holding
| ."dist-tags" as $tags
| .versions as $versions
| $versions[$version] as $published
| ($version | rank) as $target
| ($before + {($changed): $version}) as $after
| if .name != $pkg.name or ($tags | type) != "object" or ($versions | type) != "object"
    or ($versions | length) == 0 or ($tags.latest | type) != "string"
    or (($tags | has($manifest.toolsTag)) and ($tags[$manifest.toolsTag] | type) != "string")
  then error("Expected a registered package")
  elif (if $before == null then $canonical != $tags
        else [$canonical, $tags] | any(. != $before and . != $after) end)
  then error("Unexpected npm dist-tag change or disagreement")
  elif ($versions | keys | any(. != $version and rank >= $target))
  then error("Cannot use an older or ambiguous release")
  elif ([$tags.latest, $tags[$manifest.toolsTag]] | any(
    if $requirements == "exact" then . != $version
    else . != null and (. as $v | ($versions[$v] == null or (. != $version and rank >= $target))) end))
  then error("Cannot use these consumer tags")
  elif ($versions | has($version) | not) and ($tags | has($holding) | not) and $requirements == "publish"
  then "missing"
  elif $changed == $holding and ($versions | has($version) | not) then "pending"
  elif $published.name != $pkg.name or $published.version != $version
    or $published.dist.integrity != $pkg.integrity or $published.dist.shasum != $pkg.shasum
    or $published.dist.tarball != "https://registry.npmjs.org/\($pkg.name)/-/\($pkg.name | split("/") | last)-\($version).tgz"
    or $published.repository.url != "git+https://github.com/ririnto/tlaplus-plugin.git"
  then error("Missing release or mismatched identity or tarball integrity")
  elif $changed == $holding and ($published.dist | has("attestations") | not) then "pending"
  elif $published.dist.attestations.provenance.predicateType != "https://slsa.dev/provenance/v1"
  then error("Unexpected provenance")
  elif $published.dist.attestations.url != "https://registry.npmjs.org/-/npm/v1/attestations/\($pkg.name | sub("/"; "%2f"))@\($version)"
  then error("Unexpected attestation URL")
  elif $before != null and ($tags != $after or $canonical != $after) then "pending"
  elif $tags[$holding] != $version then error("Missing or mismatched holding tag")
  else $published.dist.attestations.url end
