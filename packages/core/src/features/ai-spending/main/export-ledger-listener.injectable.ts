/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import writeFileInjectable from "../../../common/fs/write-file.injectable";
import electronDialogInjectable from "../../../main/electron-app/features/electron-dialog.injectable";
import { exportAiLedgerChannel } from "../common/state";
import { toLedgerCsv } from "./ledger-file";
import aiLedgerFileInjectable from "./ledger-file.injectable";

const exportAiLedgerListenerInjectable = getRequestChannelListenerInjectable({
  id: "export-ai-ledger-listener",
  channel: exportAiLedgerChannel,
  getHandler: (di) => async () => {
    const entries = await di.inject(aiLedgerFileInjectable).all();
    const { canceled, filePath } = await di.inject(electronDialogInjectable).showSaveDialog({
      title: "Export the AI usage ledger",
      buttonLabel: "Export",
      defaultPath: "freelens-ai-usage.csv",
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });

    if (canceled || !filePath) {
      return { count: entries.length };
    }

    await di.inject(writeFileInjectable)(filePath, toLedgerCsv(entries));

    return { file: filePath, count: entries.length };
  },
});

export default exportAiLedgerListenerInjectable;
