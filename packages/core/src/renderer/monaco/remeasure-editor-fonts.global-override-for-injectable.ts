/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import remeasureEditorFontsInjectable from "./remeasure-editor-fonts.injectable";

export default getGlobalOverride(remeasureEditorFontsInjectable, () => ({ run: () => {} }));
