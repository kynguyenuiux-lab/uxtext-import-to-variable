// ========== App Translations Sync - code.js ==========
figma.showUI(__html__, { width: 520, height: 560 });

let cancelRequested = false;

// ----------------------------------------------------
// Naming strategy: 'underscore' => Common_guideToGPay
//                  'slash'      => Common/guideToGPay
// Đổi tại đây nếu muốn.
// ----------------------------------------------------
const NAMING_STRATEGY = 'underscore'; // <<<

// ---------- UI messaging ----------
function postProgress({ percent, processed, totalCount, errors, note, log }) {
  figma.ui.postMessage({ type: "progress", percent, processed, totalCount, errors, note: note||"", log });
}
function postDone(summary) {
  // Avoid object spread for Figma compatibility
  var msg = { type: "done" };
  if (summary && typeof summary === "object") {
    for (var k in summary) {
      if (Object.prototype.hasOwnProperty.call(summary, k)) {
        msg[k] = summary[k];
      }
    }
  }
  figma.ui.postMessage(msg);
}
function postError(message) { figma.ui.postMessage({ type: "error", message }); }
function postCanceled() { figma.ui.postMessage({ type: "canceled" }); }

// ---------- Modes parser ----------
function parseModes(modesText) {
  const out = [];
  if (!modesText) return out;
  const parts = modesText.split(",").map(s => s.trim()).filter(Boolean);
  for (const p of parts) {
    const m = p.match(/^(.*)\(([^)]+)\)\s*$/);
    if (m) { const label=m[1].trim(); const code=m[2].trim(); out.push({ code, name: `${label} (${code})` }); continue; }
    if (/^[a-z]{2,5}(-[A-Za-z]{2,8})?$/.test(p)) { out.push({ code:p, name:p }); continue; }
    const code = p.toLowerCase().replace(/\s+/g, "-");
    out.push({ code, name:p });
  }
  return out;
}

// ---------- Naming helpers (mới) ----------
function joinByStrategy(segments) { // <<<
  const cleaned = segments.map(s => String(s||'').trim()).filter(Boolean);
  if (NAMING_STRATEGY === 'underscore') return cleaned.join('_');
  return cleaned.join('/');
}
function normalizeKeyPathString(raw) { // <<<
  // chuyển "." và "/" thành đúng theo NAMING_STRATEGY
  let s = String(raw || '').trim();
  if (NAMING_STRATEGY === 'underscore') {
    s = s.replace(/[/.]+/g, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '');
  } else {
    s = s.replace(/[.]+/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  }
  return s;
}
function smartSplitKey(k) { // dùng cho flatten keys: nhận cả "A/B" hoặc "A.B"
  if (k.includes('/') || k.includes('.')) return k.split(/[/.]/g);
  return [k];
}

// ---------- JSON flatten helpers ----------
function detectLangCodes(root) {
  const freq = new Map();
  const visit = (node) => {
    if (node && typeof node === "object" && !Array.isArray(node)) {
      const keys = Object.keys(node);
      const isLangObj = keys.length>0 && keys.every(k => typeof node[k] === "string" || node[k] == null);
      if (isLangObj) { for (const k of keys) freq.set(k, (freq.get(k)||0)+1); }
      else { for (const k of keys) visit(node[k]); }
    }
  };
  visit(root);
  return Array.from(freq.keys());
}

/**
 * Lồng nhóm/phẳng → { "Common_x":{en:".."} } hoặc "Common/x" tùy NAMING_STRATEGY
 */
function flattenTranslations(obj, langCodesSet, path = [], out = {}) {
  if (cancelRequested) return out;
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    const keys = Object.keys(obj);
    const isLeaf = keys.length>0 && keys.every(k => langCodesSet.has(k) && (typeof obj[k] === "string" || obj[k]==null));
    if (isLeaf) {
      const name = joinByStrategy(path); // <<< dùng strategy
      out[name] = out[name] || {};
      for (const code of langCodesSet) if (obj[code]!=null) out[name][code] = String(obj[code]);
      return out;
    }
    for (const k of keys) {
      const parts = smartSplitKey(k); // <<< hỗ trợ "." hoặc "/"
      flattenTranslations(obj[k], langCodesSet, path.concat(parts), out);
    }
  }
  return out;
}

/**
 * Adapter cho JSON dạng data[]/keys[]/translations{}
 * → { root: { "Common_x": {en:".."} }, languages:[...] }
 */
function normalizeExternalJSON(raw) {
  if (raw && Array.isArray(raw.data)) {
    const result = {};
    var metaLangs = [];
    if (raw.meta && Array.isArray(raw.meta.languages)) {
      metaLangs = raw.meta.languages;
    }
    const langsSet = new Set(metaLangs);

    for (const block of raw.data) {
      const groupName = String(block.group || "").trim();
      const items = Array.isArray(block.keys) ? block.keys : [];
      for (const item of items) {
        let keyPathRaw = (item.fullKey || "").trim();
        // Nếu có fullKey thì chỉ dùng fullKey, không ghép group hay keyName
        if (!keyPathRaw) {
          const keyName = String(item.keyName || "").trim();
          keyPathRaw = groupName ? `${groupName}.${keyName}` : keyName;
        }
        if (!keyPathRaw) continue;

        const varName = normalizeKeyPathString(keyPathRaw); // <<< ra Common_guideToGPay hoặc Common/guideToGPay
        const trans = item.translations || {};
        if (!result[varName]) result[varName] = {};
        for (const [lang, val] of Object.entries(trans)) {
          if (val != null) { result[varName][lang] = String(val); langsSet.add(lang); }
        }
      }
    }
    return { root: result, languages: Array.from(langsSet) };
  }
  return { root: raw, languages: [] };
}

// ---------- Figma Variables helpers ----------
async function ensureCollectionByName(name) {
  const cols = figma.variables.getLocalVariableCollections();
  let col = cols.find(c => c.name === name);
  if (!col) col = figma.variables.createVariableCollection(name);
  return col;
}
function ensureModes(collection, modeNamesIterable) {
  const existing = new Map(collection.modes.map(m => [m.name, m.modeId]));
  const ensured = new Map(existing);
  for (const modeName of modeNamesIterable) {
    if (modeName === "__DEFAULT_MODE__") continue;
    if (!ensured.has(modeName)) ensured.set(modeName, collection.addMode(modeName));
  }
  return ensured;
}
function findLocalVariableByNameAndCollection(name, collectionId) {
  const vars = figma.variables.getLocalVariables();
  return vars.find(v => v.name === name && v.variableCollectionId === collectionId);
}
async function upsertStringVariable({ collection, name, valuesByMode }) {
  let v = findLocalVariableByNameAndCollection(name, collection.id);
  if (!v) v = figma.variables.createVariable(name, collection.id, "STRING");
  const modesMap = ensureModes(collection, valuesByMode.keys());
  const defaultModeId = collection.defaultModeId;
  for (const [modeName, raw] of valuesByMode.entries()) {
    const modeId = (modeName === "__DEFAULT_MODE__") ? defaultModeId : modesMap.get(modeName);
    v.setValueForMode(modeId, String(raw));
  }
  return !!v;
}

// ---------- Build model & sync ----------
function buildModelFromJson(jsonText, collectionName, modesInput) {
  let raw;
  try { raw = JSON.parse(jsonText); }
  catch (e) {
    var msg = "";
    if (e && typeof e === "object" && e.message) {
      msg = e.message;
    } else {
      msg = String(e);
    }
    throw new Error("JSON không hợp lệ: " + msg);
  }

  const { root, languages: langsFromMeta } = normalizeExternalJSON(raw);

  const uiModes = parseModes(modesInput);
  let codes = uiModes.map(m => m.code);
  if (!codes.length) codes = langsFromMeta.length ? langsFromMeta : detectLangCodes(root);
  if (!codes.length) throw new Error("Không tìm thấy mã ngôn ngữ. Hãy nhập Modes ở UI (vd: en,km,zh).");

  const codeToModeName = new Map();
  if (uiModes.length) for (const m of uiModes) codeToModeName.set(m.code, m.name);
  else for (const c of codes) codeToModeName.set(c, c);

  const langSet = new Set(codes);
  const flat = flattenTranslations(root, langSet, [], {}); // keys đã theo NAMING_STRATEGY

  const model = new Map();
  model.set(collectionName, new Map());
  const col = model.get(collectionName);

  for (const [name, langMap] of Object.entries(flat)) {
    const valuesByMode = new Map();
    for (const [code, val] of Object.entries(langMap)) {
      const modeName = codeToModeName.get(code) || code;
      valuesByMode.set(modeName, val);
    }
    col.set(name, { valuesByMode });
  }

  return { model, modeNames: Array.from(new Set([...codeToModeName.values()])) };
}

async function syncModel({ model, modeNames }) {
  let totalVariables = 0; for (const [, varsMap] of model.entries()) totalVariables += varsMap.size;
  const totalCount = totalVariables + model.size;

  let processed = 0, errors = 0;
  cancelRequested = false;

  for (const [collectionName, varsMap] of model.entries()) {
    if (cancelRequested) break;

    let col;
    try {
      col = await ensureCollectionByName(collectionName);
      ensureModes(col, modeNames);
    } catch (e) {
      errors++; processed++;
      postProgress({ percent:(processed/totalCount)*100, processed, totalCount, errors,
        note:`Lỗi tạo/tìm Collection: ${collectionName}`, log:String(e) });
      continue;
    }

    processed++;
    postProgress({ percent:(processed/totalCount)*100, processed, totalCount, errors,
      note:`Collection: ${collectionName}`, log:`Ensured modes: ${modeNames.join(", ")}` });

    for (const [varName, spec] of varsMap.entries()) {
      if (cancelRequested) break;
      try {
        await upsertStringVariable({ collection: col, name: varName, valuesByMode: spec.valuesByMode });
      } catch (e) {
        errors++;
        var errMsg = String(e);
        postProgress({
          percent: (processed/totalCount)*100,
          processed,
          totalCount,
          errors,
          note: `Lỗi biến: ${varName}`,
          log: `❌ Không tạo được variable với ID: <span style='color:#dc2626;font-weight:bold;'>${varName}</span>\nLý do: ${errMsg}`
        });
      }
      processed++;
      if (processed % 200 === 0) await new Promise(r => setTimeout(r, 0));
      postProgress({ percent:(processed/totalCount)*100, processed, totalCount, errors, note:`Đang xử lý: ${varName}` });
    }
  }

  return { percent:100, processed, totalCount, errors,
           note: cancelRequested ? "Đã hủy." : "Hoàn tất.",
           summary:`Đã xử lý ${processed}/${totalCount} bước, lỗi: ${errors}.` };
}

// ---------- Bridge ----------
figma.ui.onmessage = async (msg) => {
  if (msg.type === "sync") {
    cancelRequested = false;
    try {
      postProgress({ percent:0, processed:0, totalCount:0, errors:0, note:"Đang đọc JSON…" });
      const { model, modeNames } = buildModelFromJson(msg.jsonText, msg.collectionName, msg.modesText);
      postProgress({ percent:1, processed:0, totalCount:0, errors:0, note:"Đang tạo/cập nhật variables…" });
      const summary = await syncModel({ model, modeNames });
      figma.notify("Sync completed!");
      postDone(summary);
    } catch (e) {
      figma.notify("Sync lỗi.");
      postError((e && e.message) || String(e));
    }
  }
  if (msg.type === "cancel") { cancelRequested = true; postCanceled(); }
};
