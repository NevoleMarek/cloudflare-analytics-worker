func noteDidSave(record: (DemoEvent) async throws -> Void) async rethrows {
    try await record(.saved(.note))
}

func runExample() async {
    var recordedKeys: [String] = []
    await noteDidSave { event in
        recordedKeys.append(event.eventKey)
    }

    precondition(recordedKeys == ["saved_note"])
    precondition(DemoEvent.orderedKeys.contains("saved_note"))
    print(recordedKeys[0])
}

await runExample()
