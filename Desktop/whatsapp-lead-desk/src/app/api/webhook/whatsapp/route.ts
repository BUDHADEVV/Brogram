import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { generateLeadResponse } from "@/lib/gemini";

// Helper function to send a WhatsApp text message via Meta Cloud API
async function sendWhatsAppMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
}) {
  const response = await fetch(
    `https://graph.facebook.com/v27.0/${params.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: params.to,
        type: "text",
        text: { body: params.text },
      }),
    }
  );

  if (!response.ok) {
    console.error("Meta API Send Error:", await response.text());
  }
}

// 1. GET HANDLER: Meta calls this once when you register your Webhook URL
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new NextResponse(challenge, { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

// 2. POST HANDLER: Meta calls this every time an incoming message arrives
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const value = body.entry?.[0]?.changes?.[0]?.value;
    const message = value?.messages?.[0];

    // Ignore delivery/read status receipts and non-text messages
    if (!message || message.type !== "text") {
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }

    const phoneNumberId = value.metadata?.phone_number_id;
    const customerPhone = message.from;
    const waMessageId = message.id;
    const customerText = message.text.body;

    // Look up which client workspace owns this WhatsApp number
    const { data: workspace } = await supabase
      .from("workspaces")
      .select("*")
      .eq("whatsapp_phone_id", phoneNumberId)
      .single();

    if (!workspace) {
      return NextResponse.json({ status: "unknown_workspace" }, { status: 200 });
    }

    // Save incoming message; unique constraint on wa_message_id prevents duplicate replies
    const { error: insertError } = await supabase.from("messages").insert({
      workspace_id: workspace.id,
      wa_message_id: waMessageId,
      customer_phone: customerPhone,
      role: "user",
      content: customerText,
    });

    if (insertError) {
      return NextResponse.json({ status: "duplicate_ignored" }, { status: 200 });
    }

    // Fetch last 8 messages for conversation memory
    const { data: recentMessages } = await supabase
      .from("messages")
      .select("role, content")
      .eq("workspace_id", workspace.id)
      .eq("customer_phone", customerPhone)
      .order("created_at", { ascending: false })
      .limit(8);

    const history = (recentMessages || []).reverse().slice(0, -1) as {
      role: "user" | "assistant";
      content: string;
    }[];

    // Ask Gemini for both the reply and any extracted booking details
    const decision = await generateLeadResponse({
      businessName: workspace.business_name,
      knowledgeBase: workspace.knowledge_base,
      history,
      latestMessage: customerText,
    });

    // Save AI reply to conversation history
    await supabase.from("messages").insert({
      workspace_id: workspace.id,
      customer_phone: customerPhone,
      role: "assistant",
      content: decision.replyText,
    });

    // If booking details are complete, save the lead & notify the business owner
    if (decision.isBookingConfirmed) {
      await supabase.from("leads").insert({
        workspace_id: workspace.id,
        customer_phone: customerPhone,
        customer_name: decision.customerName,
        service_interested: decision.serviceInterested,
        preferred_time: decision.preferredTime,
      });

      if (workspace.owner_alert_phone) {
        await sendWhatsAppMessage({
          phoneNumberId: workspace.whatsapp_phone_id,
          accessToken: workspace.whatsapp_access_token,
          to: workspace.owner_alert_phone,
          text: `🔔 New Lead Booked!\nName: ${decision.customerName || "N/A"}\nPhone: +${customerPhone}\nService: ${decision.serviceInterested || "N/A"}\nSlot: ${decision.preferredTime || "N/A"}`,
        });
      }
    }

    // Send the AI reply back to the customer
    await sendWhatsAppMessage({
      phoneNumberId: workspace.whatsapp_phone_id,
      accessToken: workspace.whatsapp_access_token,
      to: customerPhone,
      text: decision.replyText,
    });

    return NextResponse.json({ status: "ok" }, { status: 200 });
  } catch (error) {
    console.error("Webhook processing error:", error);
    return NextResponse.json({ status: "error_handled" }, { status: 200 });
  }
}