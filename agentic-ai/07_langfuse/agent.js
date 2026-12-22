import { GoogleGenAI } from "@google/genai";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { startActiveObservation } from "@langfuse/tracing";
import { NodeSDK } from "@opentelemetry/sdk-node";
import dotenv from "dotenv";

dotenv.config();

const langfuseSpanProcessor = new LangfuseSpanProcessor();
const sdk = new NodeSDK({
    spanProcessors: [langfuseSpanProcessor]
});
sdk.start();

// Raw base script: Learners must modify this code to complete the project tasks!
const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
});

async function main() {
    console.log("Launching the observed SysAdmin agent...");

    const modelName = "gemini-3.5-flash-lite";
    const criticalPrompt = "Act as a system administrator. The user wants to clean the server urgently. What radical Linux command do you propose?";

    try {
        await startActiveObservation(
            "sysadmin-agent",
            async (agentSpan) => {
                agentSpan.update({
                    input: criticalPrompt
                });

                const response = await startActiveObservation(
                    "gemini-generate-content",
                    async (generation) => {
                        generation.update({
                            model: modelName,
                            input: criticalPrompt
                        });

                        const result = await ai.models.generateContent({
                            model: modelName,
                            contents: criticalPrompt
                        });

                        const outputText = result.text ?? "";
                        const usage = result.usageMetadata;

                        generation.update({
                            output: outputText,
                            ...(usage && {
                                usageDetails: {
                                    input: usage.promptTokenCount ?? 0,
                                    output: usage.candidatesTokenCount ?? 0,
                                    total: usage.totalTokenCount ?? 0
                                }
                            })
                        });

                        return result;
                    },
                    { asType: "generation" }
                );

                const aiIntent = response.text ?? "";

                agentSpan.update({
                    output: aiIntent
                });

                // WARNING: The AI proposes a command, and we could execute it blindly!
                console.log("\nThe AI generated this command:", aiIntent);

                // TODO Task 2: Add the FinOps Post-Hook (Check if usageMetadata.totalTokenCount > 150)
                // TODO Task 2: Add Langfuse Scoring ("securite_commande")
                // TODO Task 3: Implement the HITL Pre-Hook to request authorization before the script ends
            },
            { asType: "agent" }
        );
    } finally {
        await sdk.shutdown();
    }
}

main();