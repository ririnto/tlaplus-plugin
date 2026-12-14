def date:
  capture("^[0-9]+\\.[0-9]+\\.[0-9]+-(?<calver>[0-9]{1,4}\\.[0-9]+\\.[0-9]+\\.[0-9]+)$").calver
  | split(".") | map(tonumber);

type == "object" and ([.latest, .[$toolsTag]] | all(
  if $requirements == "exact" then . == $version
  else . == null or . == $version or ((date // error("Unrecognized release version")) < ($version | date))
  end
))
