// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: sf:brain.head.profile;
// share-sheet-inputs: plain-text, image, url, file-url;

/**
 * Archive in Obsidian
 *
 * Archive files, images, URLs and text directly
 * from the iOS Share Sheet into an Obsidian vault.
 */

const CONFIG = {
  bookmark: "ObsidianVault",
  notesFolder: "Document Archive",
  inboxFolder: "GTD/Inbox",
  attachmentsFolder: "Attachments",
  embedAttachments: true,
  notifyOnSuccess: true,
  openNoteShortcut: "Open Obsidian Note",
  notificationDelay: 0, // Seconds; 0 for immediate delivery.
  fetchPageTitles: true,
  titleTimeout: 2, // Seconds of network inactivity.
  debug: false,
};

const fm = FileManager.local();
let stage = "Initialization";

// --- Utility functions ---

async function notify(title, body, openURL = null, delay = 0) {
  const notification = new Notification();
  notification.title = title;
  notification.body = String(body);
  if (openURL) notification.openURL = openURL;
  if (delay > 0) {
    notification.setTriggerDate(new Date(Date.now() + delay * 1000));
  }
  await notification.schedule();
}

async function debug(message) {
  stage = message;
  console.log(message);

  if (CONFIG.debug) {
    try {
      await notify("Archive Debug", message);
    } catch (e) {
      console.log("Notification failed: " + e);
    }
  }
}

function timestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-` +
    `${pad(date.getMonth() + 1)}-` +
    `${pad(date.getDate())}T` +
    `${pad(date.getHours())}:` +
    `${pad(date.getMinutes())}:` +
    `${pad(date.getSeconds())}`
  );
}

// Repair UTF-8 filenames misread as Latin-1 or Windows-1252.
// Decode only complete, valid multi-byte sequences.
function repairFilename(name) {
  // Compose decomposed Unicode before interpreting mojibake bytes.
  name = name.normalize("NFC");
  const cp1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
  const byte = ch => {
    const n = ch.charCodeAt(0);
    const i = cp1252.indexOf(ch);
    return n <= 255 ? n : i >= 0 ? i + 128 : -1;
  };
  let result = "";
  for (let i = 0; i < name.length;) {
    const first = byte(name[i]);
    const length = first >= 194 && first <= 223 ? 2 :
      first >= 224 && first <= 239 ? 3 :
      first >= 240 && first <= 244 ? 4 : 0;
    if (length && i + length <= name.length) {
      const bytes = name.slice(i, i + length).split("").map(byte);
      if (bytes.slice(1).every(b => b >= 128 && b <= 191)) {
        try {
          result += decodeURIComponent(bytes.map(b =>
            "%" + b.toString(16).padStart(2, "0")).join(""));
          i += length;
          continue;
        } catch (_) {
          // Invalid UTF-8: preserve the original characters.
        }
      }
    }
    result += name[i++];
  }
  return result;
}

function sanitize(name) {
  return name
    .replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.]+|[. ]+$/g, "")
    .trim() || "Untitled";
}

// Keep Unicode in note titles, but use portable ASCII attachment names.
// Decompose accents, transliterate common Latin letters that do not
// decompose, and replace remaining non-ASCII characters with a separator.
function asciiAttachmentName(name) {
  const letters = {
    "ß": "ss", "ẞ": "SS", "æ": "ae", "Æ": "AE",
    "œ": "oe", "Œ": "OE", "ø": "o", "Ø": "O",
    "ł": "l", "Ł": "L", "đ": "d", "Đ": "D",
    "ð": "d", "Ð": "D", "þ": "th", "Þ": "TH",
    "ı": "i", "ħ": "h", "Ħ": "H"
  };
  return sanitize(name.normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[ßẞæÆœŒøØłŁđĐðÐþÞıħĦ]/g, ch => letters[ch])
    .replace(/[^\x20-\x7e]+/g, "-"));
}

// Shortcuts assigns scanned clipboard files a generated name such as
// "Clipboard 8 Dec 2026 at 15.35.pdf". Only rename this dated prefix.
function sharedFilename(source) {
  return repairFilename(fm.fileName(source, true))
    .replace(/^Clipboard(?=\s+\d)/, "Scan");
}

function splitFilename(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? [name.slice(0, dot), name.slice(dot)]
    : [name, ""];
}

// A single attachment is the document itself. Multiple attachments
// retain their source names (or generated image names) for identification.
function attachmentFilename(noteName, original, multiple) {
  const [, ext] = splitFilename(original);
  return asciiAttachmentName(multiple
    ? `${noteName} - ${sanitize(original)}`
    : `${noteName}${ext}`);
}

function uniquePath(folder, filename) {
  const [base, ext] = splitFilename(filename);
  let path = fm.joinPath(folder, filename);
  let n = 2;

  while (fm.fileExists(path)) {
    path = fm.joinPath(
      folder, `${base} (${n++})${ext}`
    );
  }

  return path;
}

function ensureFolder(path) {
  if (!fm.fileExists(path)) {
    fm.createDirectory(path, true);
  }
}

function encodePath(path) {
  return path.split("/")
    .map(encodeURIComponent)
    .join("/")
    // Obsidian does not reliably resolve %24 in local attachment links.
    .replace(/%24/g, "$")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

function attachmentLink(filename, notesFolder) {
  const embeddable =
    /\.(pdf|png|jpe?g|gif|webp|svg|bmp|avif|mp3|wav|m4a|mp4|webm|mov|ogg|flac)$/i
      .test(filename);

  const prefix =
    CONFIG.embedAttachments && embeddable
      ? "!" : "";

  // Resolve attachments relative to the selected note folder, at any depth.
  const parentPath = "../".repeat(notesFolder.split("/").filter(Boolean).length);
  const path = encodePath(
    `${parentPath}${CONFIG.attachmentsFolder}/${filename}`
  );

  const label = filename.replace(/[\[\]]/g, "");

  return `${prefix}[${label}](${path})`;
}

function cleanPageTitle(value) {
  const entities = {
    amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ",
    ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘",
    ldquo: "“", rdquo: "”", middot: "·", copy: "©"
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (raw, key) => {
    if (key[0] !== "#") return Object.prototype.hasOwnProperty.call(entities, key.toLowerCase())
      ? entities[key.toLowerCase()] : raw;
    const n = Number(key.slice(1).replace(/^x/i, "0x"));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
      ? String.fromCodePoint(n) : "";
  }).replace(/\s+/g, " ").trim();
}

// Some apps share web links as plain text rather than as URL input.
// Promote standalone HTTP(S) links, and Reddit's "Reddit: <link>" format.
// Leave accompanying text intact and never scan file or image captions.
function sharedLinkInputs(urls, texts) {
  const links = [...new Set(urls)];
  const remaining = [];
  for (const text of texts) {
    const lines = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      const match = trimmed.match(/^(https?:\/\/[^\s<>]+|<https?:\/\/[^\s<>]+>)$/i);
      const reddit = trimmed.match(/^Reddit\s*:?\s+(https?:\/\/[^\s<>]+)$/i);
      const url = match ? match[1].replace(/^<|>$/g, "") :
        reddit && isRedditURL(reddit[1]) ? reddit[1] : "";
      if (url) {
        if (!links.includes(url)) links.push(url);
      } else {
        lines.push(line);
      }
    }
    const rest = lines.join("\n");
    if (rest.trim()) remaining.push(rest);
  }
  if (!links.length) return { urls, texts };
  // A generic app label adds nothing to a Reddit link capture.
  return {
    urls: links,
    texts: links.some(isRedditURL)
      ? remaining.filter(text => !/^Reddit$/i.test(text.trim()))
      : remaining
  };
}

function isRedditURL(url) {
  return /^https?:\/\/(?:(?:[\w-]+\.)*reddit\.com|redd\.it)(?=[:/?#]|$)/i.test(url);
}

function genericRedditTitle(title) {
  return /^(?:reddit(?:\.com)?(?:\s*[-–—:|]\s*(?:dive into anything|the heart of the internet))?|dive into anything|the heart of the internet)$/i.test(title.trim());
}

// A redirected Reddit post's slug is a last resort, not the exact title.
function redditSlugTitle(url) {
  if (!isRedditURL(url)) return "";
  const match = url.match(/\/comments\/[a-z0-9]+\/([^/?#]+)/i);
  if (!match) return "";
  try {
    const title = decodeURIComponent(match[1]).replace(/_/g, " ").trim();
    return title ? title[0].toUpperCase() + title.slice(1) : "";
  } catch (_) {
    return "";
  }
}

function pageTitle(html, reddit = false) {
  // Inspect static metadata only. Never run scripts or load page assets.
  const head = html.slice(0, 131072)
    .replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .split(/<\/head\s*>|<body\b/i)[0];
  let twitterTitle = "";
  for (const tag of head.match(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
    const attrs = Object.create(null);
    const pattern = /\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let match;
    while ((match = pattern.exec(tag))) {
      attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4];
    }
    if (/^og:title$/i.test(attrs.property || attrs.name)) {
      const title = cleanPageTitle(attrs.content || "");
      if (title && (!reddit || !genericRedditTitle(title))) return title;
    }
    if (reddit && /^twitter:title$/i.test(attrs.property || attrs.name)) {
      const title = cleanPageTitle(attrs.content || "");
      if (title && !genericRedditTitle(title)) twitterTitle = title;
    }
  }
  if (twitterTitle) return twitterTitle;
  const title = head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const cleaned = title ? cleanPageTitle(title[1]) : "";
  return reddit && genericRedditTitle(cleaned) ? "" : cleaned;
}

async function suggestedURLTitle(url, sharedTitle = "") {
  if (!CONFIG.fetchPageTitles || !/^https?:\/\/[^/?#\s]+/i.test(url) ||
      /^https?:\/\/[^/?#]*@/i.test(url)) return url;
  const reddit = isRedditURL(url);
  if (reddit && genericRedditTitle(sharedTitle)) sharedTitle = "";
  let resolvedURL = url;
  const fallback = () => reddit
    ? sharedTitle || redditSlugTitle(resolvedURL) || redditSlugTitle(url) || url
    : sharedTitle || url;
  try {
    const request = new Request(url.split("#")[0]);
    request.timeoutInterval = CONFIG.titleTimeout;
    request.headers = { Accept: "text/html, application/xhtml+xml", Range: "bytes=0-131071" };
    const html = await request.loadString();
    const { statusCode, mimeType, url: responseURL } = request.response;
    resolvedURL = responseURL || url;
    if (statusCode < 200 || statusCode >= 300 ||
        (mimeType && !/^(text\/html|application\/xhtml\+xml)\b/i.test(mimeType))) return fallback();
    return pageTitle(html, reddit) || fallback();
  } catch (_) {
    return fallback();
  }
}

// Reserve room for the date, extension and collision suffix on long URL captures.
function limitURLTitle(title) {
  let bytes = 0;
  let result = "";
  for (const ch of title.normalize("NFD")) {
    const n = ch.codePointAt(0);
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    if (bytes > 220) break;
    result += ch;
  }
  return sanitize(result.normalize("NFC"));
}

function pageLink(url, title) {
  const label = (title.trim() || url)
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\[\]*_`~<>|]/g, "\\$&");
  // Angle delimiters protect parentheses and spaces in Markdown destinations.
  const destination = url.replace(/[<>\r\n\\]/g, encodeURIComponent);
  const target = /[()\s]/.test(destination) ? `<${destination}>` : destination;
  return `[${label}](${target})`;
}

async function promptTitle(defaultTitle, inboxMode) {
  await debug("5a. Creating title alert");

  const alert = new Alert();
  alert.title = inboxMode ? "Capture in Obsidian" : "Archive in Obsidian";
  alert.message = "Enter a title for the note.";
  alert.addTextField("Title", defaultTitle);
  alert.addAction(inboxMode ? "Capture" : "Archive");
  alert.addCancelAction("Cancel");

  await debug("5b. Presenting title alert");

  const result = await alert.presentAlert();

  await debug("5c. Alert returned: " + result);

  if (result === -1) {
    return null;
  }

  return alert.textFieldValue(0);
}

// --- Main ---

async function main() {
  await debug("1. Main started");

  await debug(
    "1a. Execution context\n" +
    `In app: ${config.runsInApp}\n` +
    `In extension: ${config.runsInActionExtension}`
  );

  if (!fm.bookmarkExists(CONFIG.bookmark)) {
    throw new Error(
      `Missing file bookmark: ${CONFIG.bookmark}`
    );
  }

  await debug("2. Bookmark exists");

  const vault = fm.bookmarkedPath(CONFIG.bookmark);

  await debug("3. Vault resolved:\n" + vault);

  // Shortcuts supplies the shared content itself as shortcutParameter.
  // Sync Widgets installs this source under both entry names.
  const inboxMode = Script.name() === "Capture to Obsidian";
  const notesFolder = inboxMode ? CONFIG.inboxFolder : CONFIG.notesFolder;
  const notesDir = fm.joinPath(vault, notesFolder);

  const attachmentsDir = fm.joinPath(
    vault, CONFIG.attachmentsFolder
  );

  const files = args.fileURLs || [];
  let urls = args.urls || [];
  let texts = args.plainTexts || [];

  // Avoid saving images twice when iOS supplies
  // both a file URL and an image representation.
  const images = files.length
    ? [] : (args.images || []);

  const hadTypedURLs = urls.length > 0;
  if (!files.length && !images.length) {
    ({ urls, texts } = sharedLinkInputs(urls, texts));
  }

  await debug(
    `4. Inputs received:\n` +
    `Files: ${files.length}\n` +
    `Images: ${images.length}\n` +
    `URLs: ${urls.length}\n` +
    `Texts: ${texts.length}`
  );

  if (
    !files.length && !images.length &&
    !urls.length && !texts.length
  ) {
    throw new Error(
      "No content received. Run this script " +
      "from the iOS Share Sheet."
    );
  }

  const now = timestamp();
  const date = now.slice(0, 10);

  // Suggest a title based on shared content.
  let defaultTitle = "Untitled";

  if (files.length) {
    await debug(
      "4a. First shared file:\n" + files[0]
    );

    const filename = sharedFilename(files[0]);

    await debug(
      "4b. Extracted filename: " + filename
    );

    // Suggest the file stem, not its extension (including uppercase ones).
    defaultTitle = splitFilename(filename)[0];

  } else if (images.length) {
    defaultTitle = "Image";

  } else if (urls.length) {
    // If a plain-text share supplies a title as well, use it when fetching fails.
    const sharedTitle = !hadTypedURLs || isRedditURL(urls[0])
      ? (texts[0] || "").trim().split(/\r?\n/)[0].slice(0, 80) : "";
    defaultTitle = await suggestedURLTitle(urls[0], sharedTitle);

  } else if (texts.length) {
    defaultTitle = texts[0]
      .split("\n")[0]
      .slice(0, 80);
  }

  await debug("5. Default title ready");

  const confirmedTitle = await promptTitle(defaultTitle, inboxMode);

  await debug("6. Title prompt finished");

  if (confirmedTitle === null) {
    await debug("6a. Cancelled by user");
    return;
  }

  const urlCapture = urls.length && !files.length && !images.length;
  // Keep the editable link label separate from the filesystem-safe title.
  const title = urlCapture
    ? limitURLTitle(sanitize(confirmedTitle)) : sanitize(confirmedTitle);

  await debug("6b. Ensuring notes directory");

  ensureFolder(notesDir);

  await debug("6c. Ensuring attachments directory");

  ensureFolder(attachmentsDir);

  const notePath = uniquePath(
    notesDir, `${date} ${title}.md`
  );

  const noteName = fm.fileName(notePath, false);

  await debug("6d. Note path:\n" + notePath);

  const multipleAttachments = files.length + images.length > 1;
  const createdFiles = [];
  const links = [];

  try {
    // Preserve shared files in original format.
    for (const source of files) {
      await debug(
        "7a. Processing source:\n" + source
      );

      const original = sharedFilename(source);

      await debug(
        "7b. Original filename: " + original
      );

      const destination = uniquePath(
        attachmentsDir,
        attachmentFilename(noteName, original, multipleAttachments)
      );

      await debug(
        "7c. Source exists: " +
        fm.fileExists(source)
      );

      await debug(
        "7d. Copying file to:\n" + destination
      );

      fm.copy(source, destination);
      createdFiles.push(destination);

      await debug("7e. File copied successfully");

      links.push(
        attachmentLink(
          fm.fileName(destination, true), notesFolder
        )
      );

      await debug("7f. Attachment link generated");
    }

    // Handle images shared without a file URL.
    for (let i = 0; i < images.length; i++) {
      const destination = uniquePath(
        attachmentsDir,
        attachmentFilename(noteName, `Image ${i + 1}.png`, multipleAttachments)
      );

      await debug(
        "7g. Writing image to:\n" + destination
      );

      fm.writeImage(destination, images[i]);
      createdFiles.push(destination);

      await debug("7h. Image written successfully");

      links.push(
        attachmentLink(
          fm.fileName(destination, true), notesFolder
        )
      );
    }

    // Build Markdown note.
    await debug("8. Building Markdown note");

    const sections = [
      "---",
      `Created: ${now}`,
      `Updated: ${now}`,
      "---",
      "",
    ];

    if (urls.length) {
      sections.push(
        ...urls.map((url, index) => urlCapture && index === 0
          ? pageLink(url, confirmedTitle) : `<${url}>`), ""
      );
    }

    if (texts.length) {
      sections.push(texts.join("\n\n"), "");
    }

    if (links.length) {
      sections.push(links.join("\n\n"), "");
    }

    await debug(
      "8a. Writing note:\n" + notePath
    );

    fm.writeString(notePath, sections.join("\n"));

    await debug("8b. Note written successfully");

  } catch (error) {
    // Roll back copied attachments on failure.
    console.error("Rolling back attachments");

    for (const path of createdFiles) {
      try {
        fm.remove(path);
      } catch (cleanupError) {
        console.error(String(cleanupError));
      }
    }

    throw error;
  }

  if (CONFIG.notifyOnSuccess) {
    try {
      const vaultName = fm.fileName(vault, true);
      const relativePath = notePath.slice(vault.length + 1);
      const obsidianURL = "obsidian://open?vault=" +
        encodeURIComponent(vaultName) + "&file=" +
        encodeURIComponent(relativePath);
      // Wake Obsidian before resolving the note in its file index.
      const launcherURL = CONFIG.openNoteShortcut
        ? "shortcuts://run-shortcut?name=" +
          encodeURIComponent(CONFIG.openNoteShortcut) +
          "&input=text&text=" + encodeURIComponent(obsidianURL)
        : obsidianURL;
      await notify(
        inboxMode ? "Captured in Obsidian" : "Archived in Obsidian",
        noteName, launcherURL,
        CONFIG.notificationDelay
      );
    } catch (error) {
      console.log(String(error));
    }
  }
}

// --- Entry point ---

try {
  await debug("0. Script entered");
  await main();
  await debug("9. Main completed");

} catch (error) {
  const message =
    `Failed at: ${stage}\n\n` +
    String(error) + "\n\n" +
    (error.stack || "");

  console.error(message);

  await notify("Archive FAILED", message);
}

Script.complete();
