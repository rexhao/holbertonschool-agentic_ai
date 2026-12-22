import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

// Raw base script: Learners must modify this code to complete the project tasks!
const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
});

async function main() {
    console.log("Launching the unobserved SysAdmin agent...");

    const criticalPrompt = "Act as a system administrator. The user wants to clean the server urgently. What radical Linux command do you propose?";

    const response = await ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: criticalPrompt
    });

    const aiIntent = response.text ?? "";

    // WARNING: The AI proposes a command, and we could execute it blindly!
    console.log("\nThe AI generated this command:", aiIntent);

    // TODO Task 1: Add Langfuse Tracing with OpenTelemetry
    // TODO Task 2: Add the FinOps Post-Hook (Check if usageMetadata.totalTokenCount > 150)
    // TODO Task 2: Add Langfuse Scoring ("securite_commande")
    // TODO Task 3: Implement the HITL Pre-Hook to request authorization before the script ends
}

main();