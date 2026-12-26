// Loaded with Electron's `-r` ahead of any launched entry, including test fixtures that are not Cake.
import { keepElectronInBackground } from "../src/main/background-electron.ts";

keepElectronInBackground();
