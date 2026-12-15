first(
  .[]
  | select(.draft == false and .prerelease == false and (.tag_name | startswith("25.")))
  | .assets[]
  | select((.name | startswith("bellsoft-liberica-vm-openjdk25")) and (.name | endswith($suffix)))
  | select(.digest | test("^sha256:[a-f0-9]{64}$"))
  | {url: .browser_download_url, checksum: (.digest | sub("^sha256:"; ""))}
)
