import { Command } from "commander";
import { PairingDaemon } from "./daemon.js";

export const linkCommand = new Command("link")
  .description("Connect local squad to Mission Control via outbound relay")
  .requiredOption("-k, --key <key>", "Pairing key from Mission Control (tfn_live_...)")
  .option("-u, --relay-url <url>", "Mission Control relay URL", "https://task-force-null.buenatura.org")
  .option("-t, --toc-url <url>", "Local TOC base URL", "http://127.0.0.1:8765")
  .option("-d, --debug", "Enable debug logging")
  .action(async (options) => {
    const daemon = new PairingDaemon({
      pairingKey: options.key,
      relayUrl: options.relayUrl,
      tocUrl: options.tocUrl,
      debug: options.debug,
    });

    await daemon.start();
  });