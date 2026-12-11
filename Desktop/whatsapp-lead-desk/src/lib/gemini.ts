import { GoogleGenAI, Type } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

export interface AgentDecision {
  replyText: string;
  customerName: string | null;
  serviceInterested: string | null;
  preferredTime: string | null;
  isBookingConfirmed: boolean;
}

export async function generateLeadResponse(params: {
  businessName: string;
  knowledgeBase: string;
  history: { role: "user" | "assistant"; content: string }[];
  latestMessage: string;
}): Promise<AgentDecision> {
  const chatHistory = params.history
    .map((m) => `${m.role === "user" ? "Customer" : "Assistant"}: ${m.content}`)
    .join("\n");

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: `Previous conversation:\n${chatHistory}\n\nLatest Customer Message: ${params.latestMessage}`,
    config: {
      systemInstruction: `You are the 24/7 WhatsApp front-desk assistant for ${params.businessName}.
Rules:
1. Reply warmly and concisely (maximum 3-4 short sentences) in the EXACT language the customer writes in (English, Malayalam, or Manglish).
2. Answer pricing, service, and timing questions STRICTLY from the Knowledge Base below. Never invent prices or promises not in the Knowledge Base.
3. Guide the customer naturally to book an appointment by asking for: (a) their Name, (b) Service needed, and (c) Preferred Day & Time.
4. Set isBookingConfirmed to true ONLY when the customer has clearly provided all three: Name, Service, and Preferred Day/Time.

Knowledge Base:
${params.knowledgeBase}`,
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          replyText: { type: Type.STRING },
          customerName: { type: Type.STRING, nullable: true },
          serviceInterested: { type: Type.STRING, nullable: true },
          preferredTime: { type: Type.STRING, nullable: true },
          isBookingConfirmed: { type: Type.BOOLEAN },
        },
        required: ["replyText", "isBookingConfirmed"],
      },
    },
  });

  return JSON.parse(response.text!) as AgentDecision;
}