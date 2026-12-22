let event = DemoEvent.saved(.note)
precondition(event.eventKey == "saved_note")
precondition(DemoEvent.orderedKeys.contains(event.eventKey))
print(event.eventKey)
