// The actions port over bb's SDK. (Slice 2, task B.)
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import type { ActionsPort } from "./port";

export function sdkActions(_bb: BbPluginApi): ActionsPort {
  throw new Error("sdkActions is not built yet.");
}
