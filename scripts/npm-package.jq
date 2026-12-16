select(length == 1) | .[0]
| select(.name == $name and .version == $version
    and .repository.url == "git+https://github.com/ririnto/tlaplus-plugin.git"
    and .tag == null and .private != true and .scripts == null
    and .dependencies == null and .peerDependencies == null
    and (if $name == $main then .publishConfig == {access:"public"}
        and .os == null and .cpu == null and .libc == null
      else ($name | ltrimstr($main + "-") | split("-")) as $platform
        | .os == [$platform[0]] and .cpu == [$platform[1]]
          and .libc == (if $platform[2] == "gnu" then ["glibc"]
            elif $platform[2] == "musl" then ["musl"] else null end)
          and .optionalDependencies == null and .publishConfig == null end))
