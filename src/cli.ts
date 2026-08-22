#!/usr/bin/env node
// Example CLI, not part of the published package. dotenv is a devDependency
// on purpose — the library itself never reads a .env file, only this demo.
import { OpenRouterAI } from "./index";
import readline from "readline";
import dotenv from "dotenv";

dotenv.config();

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
});

// apiKey is omitted here on purpose: the constructor falls back to
// process.env.OPENROUTER_API_KEY, which dotenv.config() above just loaded.
const ai = new OpenRouterAI({});

async function main() {
    rl.question("You: ", async (input) => {
        if (input.toLowerCase() === "exit") {
            rl.close();
            return;
        }

        const response = await ai.chat({ messages: [{ role: "user", content: input }] });
        console.log(`AI: ${response}`);
        main();
    });
}

main();
