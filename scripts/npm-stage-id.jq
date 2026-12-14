.[$expected.name]
| select(.name == $expected.name and .version == $version
    and .integrity == $expected.integrity and .shasum == $expected.shasum)
| .stageId
| strings
| select(test("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$"))
