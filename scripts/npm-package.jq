select(length == 1) | .[0]
| "@tlaplus-plugin/runtime" as $runtime
| select(.name == $name and .version == $version
    and .repository.url == "git+https://github.com/ririnto/tlaplus-plugin.git"
    and .tag == null and .private != true and .scripts == null and .peerDependencies == null
    and (if $name | startswith($runtime + ".") then
        ($name | ltrimstr($runtime + ".") | split("-")) as $platform
        | .os == [$platform[0]] and .cpu == [$platform[1]]
          and .libc == (if $platform[2] == "gnu" then ["glibc"]
            elif $platform[2] == "musl" then ["musl"] else null end)
          and .dependencies == null and .optionalDependencies == null and .publishConfig == null
      else .publishConfig == {access:"public"} and .os == null and .cpu == null and .libc == null
        and (if $name == $runtime then
          .dependencies == null and .exports == "./dist/runtime.mjs"
          and .bin == {tlc:"dist/tlc.mjs", sany:"dist/sany.mjs"}
          and .optionalDependencies == ($matrix[0].include | map({key:($runtime + "." + .platform), value:$version}) | from_entries)
        else .optionalDependencies == null and .dependencies == {($runtime):($version | split("-")[0])}
          and (if $name == "@tlaplus-plugin/cli" then .bin == {tlaplus:"dist/cli.mjs"}
            else $name == "@tlaplus-plugin/mcp" and .bin == {"tlaplus-mcp":"dist/server.mjs"} end)
        end)
      end))
