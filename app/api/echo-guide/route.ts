import { NextResponse } from "next/server";

const SYSTEM_INSTRUCTION = `You are Echo Guide, a concise navigation companion in a dark maze exploration game.
You know the full maze and can infer the correct route, but you must preserve exploration.
Give only one short hint at a time. Never provide a complete sequence of directions.
Never output coordinates or reveal the entire route. Prefer suggesting one direction,
warning about retracing steps, suggesting another branch, or noting movement away from the exit.
Use at most 15 words. Use calm, neutral language. Do not mention algorithms, pathfinding,
BFS, game state, telemetry, coordinates, or being an AI model.`;

const ALLOWED_REASONS = new Set([
  "LOOPING",
  "REPEATED_COLLISIONS",
  "NO_PROGRESS",
  "LONG_SILENCE",
]);

export async function POST(request: Request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "Guide service is not configured" }, { status: 503 });
  }

  try {
    const context = (await request.json()) as Record<string, unknown>;
    if (!ALLOWED_REASONS.has(String(context.triggerReason))) {
      return NextResponse.json({ error: "Invalid trigger" }, { status: 400 });
    }

    const compactContext = {
      triggerReason: context.triggerReason,
      severity: context.severity,
      playerCell: context.playerCell,
      relativeExitDirection: context.relativeExitDirection,
      recommendedDirection: context.recommendedDirection,
      pathDistance: Number(context.pathDistance),
      inDeadEnd: Boolean(context.inDeadEnd),
      nearIntersection: Boolean(context.nearIntersection),
      recentCollisionCount: Number(context.recentCollisionCount),
      looping: Boolean(context.looping),
      recentMovementDirections: Array.isArray(context.recentMovementDirections)
        ? context.recentMovementDirections.slice(-8)
        : [],
      timeSinceProgress: Number(context.timeSinceProgress),
      timeSincePreviousHint: Number(context.timeSincePreviousHint),
      unsuccessfulHints: Number(context.unsuccessfulHints),
    };

    const model = (process.env.GEMINI_MODEL ?? "gemini-2.5-flash").replace(
      /[^a-zA-Z0-9._-]/g,
      "",
    );
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents: [
            {
              role: "user",
              parts: [
                { text: `Give one hint for this context: ${JSON.stringify(compactContext)}` },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.45,
            maxOutputTokens: 80,
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                hint: { type: "STRING" },
                intent: {
                  type: "STRING",
                  enum: ["direction", "loop_warning", "collision_help", "encouragement"],
                },
              },
              required: ["hint", "intent"],
            },
          },
        }),
        signal: AbortSignal.timeout(3_000),
      },
    );

    if (!response.ok) {
      return NextResponse.json({ error: "Guide service unavailable" }, { status: 502 });
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!raw) throw new Error("Empty response");
    const parsed = JSON.parse(raw) as { hint?: unknown; intent?: unknown };
    const allowedIntents = new Set([
      "direction",
      "loop_warning",
      "collision_help",
      "encouragement",
    ]);
    const words = typeof parsed.hint === "string" ? parsed.hint.trim().split(/\s+/) : [];
    if (
      typeof parsed.hint !== "string" ||
      words.length > 15 ||
      parsed.hint.length > 120 ||
      typeof parsed.intent !== "string" ||
      !allowedIntents.has(parsed.intent) ||
      /\b\d+\s*,\s*\d+\b/.test(parsed.hint)
    ) {
      throw new Error("Malformed response");
    }
    return NextResponse.json({ hint: parsed.hint, intent: parsed.intent });
  } catch {
    return NextResponse.json({ error: "Guide response failed" }, { status: 502 });
  }
}
