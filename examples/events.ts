// Generated from an event plan. Do not edit.

export const demoPlan = {
  "app": "demo",
  "planVersion": 1,
  "participationKey": "opened",
  "slots": [
    {
      "key": "opened",
      "event": "opened",
      "properties": {}
    },
    {
      "key": "saved_note",
      "event": "saved",
      "properties": {
        "kind": "note"
      }
    }
  ],
  "planDigest": "3c8865628e5c131c2a06527a99114b05b872671f57707a81a79fa80e11f672bb"
} as const;

export type DemoEvent =
  | { readonly event: "opened"; readonly properties?: never }
  | { readonly event: "saved"; readonly properties: { readonly kind: "note" } };
