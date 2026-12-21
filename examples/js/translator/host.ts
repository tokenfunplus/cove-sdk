import { cove } from "@cove/sdk";
import { showError, start } from "./app.js";

start(cove).catch(showError);
