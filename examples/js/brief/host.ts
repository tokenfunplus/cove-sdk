import { cove } from "@tokenfunplus/cove-sdk";
import { showError, start } from "./app.js";

start(cove).catch(showError);
