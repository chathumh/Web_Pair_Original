
const express = require("express");
const fs = require("fs");
const path = require("path");
const os = require("os");
const pino = require("pino");

const {
  default: makeWASocket,
  useMultiFileAuthState,
  delay,
  makeCacheableSignalKeyStore,
  Browsers,
  jidNormalizedUser,
} = require("@whiskeysockets/baileys");

const { upload } = require("./mega");

const router = express.Router();

const logger = pino({ level: "silent" });

const BOT_NAME = "CHATHURA-MD";
const MENU_IMAGE =
  "https://github.com/chathumh/Web_Pair_Original/blob/main/pictures/WhatsApp%20Image%202026-12-06%20at%2010.52.03%20AM.jpeg?raw=true";

const PAIR_TIMEOUT = 120000;

// Remove temporary session directory
function removeFile(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, {
        recursive: true,
        force: true,
      });
    }
  } catch (error) {
    console.error("Session cleanup error:", error.message);
  }
}

// Generate random file name
function randomMegaId(length = 10) {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

  let result = "";

  for (let i = 0; i < length; i++) {
    result += chars.charAt(
      Math.floor(Math.random() * chars.length)
    );
  }

  return result + Date.now();
}

// Validate phone number
function validateNumber(number) {
  return /^[0-9]{8,15}$/.test(number);
}

// Premium Pairing Route
router.get("/", async (req, res) => {
  let number = String(req.query.number || "").replace(/\D/g, "");

  if (!number) {
    return res.status(400).json({
      status: false,
      message: "Please provide a WhatsApp number.",
      example: "/?number=947XXXXXXXX",
    });
  }

  if (!validateNumber(number)) {
    return res.status(400).json({
      status: false,
      message: "Invalid phone number. Use international format.",
    });
  }

  // Unique temporary session for every request
  const sessionDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "chathura-pair-")
  );

  let socket;
  let timeout;
  let completed = false;

  const cleanup = () => {
    if (timeout) clearTimeout(timeout);
    removeFile(sessionDir);
  };

  try {
    const { state, saveCreds } =
      await useMultiFileAuthState(sessionDir);

    socket = makeWASocket({
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(
          state.keys,
          logger
        ),
      },

      printQRInTerminal: false,
      logger,

      browser: Browsers.macOS("Safari"),

      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 10000,
    });

    socket.ev.on("creds.update", saveCreds);

    if (socket.authState.creds.registered) {
      cleanup();

      return res.status(409).json({
        status: false,
        message: "Session is already registered.",
      });
    }

    // Request pairing code
    await delay(1500);

    const pairingCode =
      await socket.requestPairingCode(number);

    if (!res.headersSent) {
      res.status(200).json({
        status: true,
        bot: BOT_NAME,
        pairing_code: pairingCode,
        message: "Pairing code generated successfully.",
      });
    }

    // Pairing timeout
    timeout = setTimeout(() => {
      if (!completed) {
        completed = true;

        console.log(
          `[${BOT_NAME}] Pairing request timed out.`
        );

        cleanup();

        try {
          socket.end(new Error("Pairing timeout"));
        } catch (_) {}
      }
    }, PAIR_TIMEOUT);

    // Connection updates
    socket.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === "open" && !completed) {
        completed = true;

        try {
          if (timeout) clearTimeout(timeout);

          await delay(2000);

          const credsPath = path.join(
            sessionDir,
            "creds.json"
          );

          if (!fs.existsSync(credsPath)) {
            throw new Error("Session credentials not found.");
          }

          const userJid = jidNormalizedUser(
            socket.user.id
          );

          // Upload credentials to Mega
          const megaUrl = await upload(
            fs.createReadStream(credsPath),
            `${randomMegaId()}.json`
          );

          if (!megaUrl || typeof megaUrl !== "string") {
            throw new Error("Mega upload failed.");
          }

          const sessionId = megaUrl.replace(
            "https://mega.nz/file/",
            ""
          );

          if (!sessionId || sessionId === megaUrl) {
            throw new Error("Invalid Mega session URL.");
          }

          const caption = `
╭━━━━━━━━━━━━━━━━━━━━━━╮
┃      👑 CHATHURA-MD
┃       PREMIUM SESSION
╰━━━━━━━━━━━━━━━━━━━━━━╯

🎉 *PAIRING SUCCESSFUL!*

✅ Your WhatsApp has been connected.

╭━━━━━━━━━━━━━━━━━━━━━━╮
┃       🔐 SESSION INFO
╰━━━━━━━━━━━━━━━━━━━━━━╯

📌 *Bot:* ${BOT_NAME}
📱 *Number:* ${number}
🟢 *Status:* Connected

⚠️ *IMPORTANT SECURITY NOTICE*

Never share your Session ID with anyone.
Anyone who has your Session ID may access your WhatsApp account.

╭━━━━━━━━━━━━━━━━━━━━━━╮
┃      💎 CHATHURA-MD
╰━━━━━━━━━━━━━━━━━━━━━━╯

> Powered by Chathura-MD
`;

          // Send premium session message
          await socket.sendMessage(userJid, {
            image: { url: MENU_IMAGE },
            caption,
          });

          // Send session ID separately
          await socket.sendMessage(userJid, {
            text: sessionId,
          });

          console.log(
            `[${BOT_NAME}] Session generated successfully for ${number}`
          );

        } catch (error) {
          console.error(
            `[${BOT_NAME}] Session error:`,
            error.message
          );

          try {
            await socket.sendMessage(
              jidNormalizedUser(socket.user.id),
              {
                text:
                  "❌ Session generation failed. Please try again.",
              }
            );
          } catch (_) {}

        } finally {
          cleanup();

          try {
            socket.end(new Error("Pairing completed"));
          } catch (_) {}
        }
      }

      if (connection === "close" && !completed) {
        completed = true;

        const statusCode =
          lastDisconnect?.error?.output?.statusCode;

        console.log(
          `[${BOT_NAME}] Pairing connection closed:`,
          statusCode || "Unknown"
        );

        cleanup();

        if (!res.headersSent) {
          res.status(503).json({
            status: false,
            message: "Pairing connection closed. Please try again.",
          });
        }
      }
    });

  } catch (error) {
    console.error(
      `[${BOT_NAME}] Pairing error:`,
      error.message
    );

    completed = true;
    cleanup();

    try {
      if (socket) {
        socket.end(error);
      }
    } catch (_) {}

    if (!res.headersSent) {
      return res.status(500).json({
        status: false,
        message: "Pairing service unavailable.",
      });
    }
  }
});

module.exports = router;
