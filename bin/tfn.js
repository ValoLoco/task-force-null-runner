#!/usr/bin/env node
import { Command } from "commander";
import { linkCommand } from "../src/link/cli.js";

const program = new Command();

program
  .name("tfn")
  .description("Task Force Null Runner - Local squad pairing for Mission Control")
  .version("0.1.0");

program.addCommand(linkCommand);

program.parseAsync(process.argv).catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});