// Spanish catalog: English text → Spanish. One file per area of the app so
// they can be edited independently; later files win on duplicate keys.

import { CORE } from "./core";
import { KUBE } from "./kube";
import { NOTES } from "./notes";
import { TOOLS } from "./tools";
import { TRAIN } from "./train";
import { WORKSPACE } from "./workspace";

export const ES: Record<string, string> = {
  ...CORE,
  ...WORKSPACE,
  ...KUBE,
  ...NOTES,
  ...TOOLS,
  ...TRAIN,
};
