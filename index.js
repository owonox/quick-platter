(() => {
  "use strict";

  // Quick-Platter (快捷拼盘) - SillyTavern 1.15 extension
  // Notes:
  // - This file is migrated from your script (modules 1-3).
  // - We keep DOM/event-based radial menu behavior, but ensure we bind safely and only once.

  const EXT = {
    id: "quick-platter",
    logPrefix: "[Quick-Platter]",
    // Chat selectors are the main stability risk; keep them centralized.
    selectors: {
      chat: "#chat",
      message: ".mes",
      messageEditBtn: ".mes_edit",
      messageDeleteBtn: ".mes_edit_delete",
      messageDoneBtn: ".mes_edit_done",
    },
  };

  const log = (...args) => console.log(EXT.logPrefix, ...args);

  function getHostWindow() {
    const candidates = [window, window.parent, window.top];
    for (const w of candidates) {
      try {
        if (w && w.$ && w.document) return w;
      } catch (e) {}
    }
    return window;
  }

  function parentWin() {
    return getHostWindow();
  }

  function parent$() {
    return parentWin().$ || window.$;
  }

  function getContext() {
    const w = parentWin();
    return w?.SillyTavern?.getContext?.() || window.SillyTavern?.getContext?.();
  }

  // =========================================================
  // Module 1: Preset Tagger (重构版 - 仅B界面)
  // =========================================================
  const PresetTagger = (() => {
    const QUICK_MENU_ID = "preset-tagger-quick-menu";
    const QUICK_OVER_ID = "preset-tagger-quick-overlay";
    const EDITOR_ID = "preset-tagger-editor";
    const STYLE_ID = "preset-tagger-styles";

    // 存储方案 v1.1.1：
    // - 分组：存预设自身 extensions.quickPlatterGroups
    //   （同时写 entryGrouping 兼容其他工具），跟随预设文件跨 ST/TT，不进 settings.json
    // - UI 状态（字号/折叠/滚动位置）：localStorage，丢了也无所谓
    // - extensionSettings.presetTagger 仅作旧数据迁移来源，迁完清理
    const UI_STORAGE_KEY = "quickPlatter_ui_v1";
    const LEGACY_LS_KEY = "presetTagger_settings";

    const PLACEHOLDER_PROMPT_IDS = [
      "worldInfoBefore",
      "personaDescription",
      "charDescription",
      "charPersonality",
      "scenario",
      "worldInfoAfter",
      "dialogueExamples",
      "chatHistory",
    ];

    let isInitialized = false;
    let uiState = { fontSizeLevel: 0, quickMenuState: {}, groupCollapseState: {} };
    let legacySettings = null; // 旧 extensionSettings.presetTagger，迁移后置 null
    const groupsCache = new Map(); // presetName -> groups[]
    const persistTimers = new Map();

    // 管理态
    let manageMode = false;
    let manageSelected = new Set();
    let rangeSelectMode = false;   // 区间选择：点起点再点终点
    let rangeAnchorKey = null;
    let lastRenderKeys = [];       // 面板当前条目顺序（批量选择用）
    let lastUngroupedKeys = [];
    let lastVisibleKeys = [];     // 当前可见条目（展开组+未分组），批量选择只作用于可见条目
    const groupsFingerprint = new Map(); // presetName -> 上次解析的 extensions 指纹

    const escapeHtml = (text) =>
      String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

    function getPromptKey(prompt) {
      if (!prompt) return null;
      const identifier = (prompt.identifier ?? "").trim();
      if (identifier) return `identifier:${identifier}`;
      const idStr = String(prompt.id ?? "").trim();
      if (idStr) return `id:${idStr}`;
      const name = (prompt.name ?? "").trim();
      if (name) return `name:${name}`;
      return null;
    }

    function findPromptByKey(preset, key) {
      if (!preset?.prompts || !key) return null;
      const colonIdx = key.indexOf(":");
      if (colonIdx === -1) return null;
      const type = key.substring(0, colonIdx);
      const value = key.substring(colonIdx + 1);
      if (!value) return null;
      switch (type) {
        case "identifier":
          return preset.prompts.find((p) => (p.identifier ?? "").trim() === value);
        case "name":
          return preset.prompts.find((p) => (p.name ?? "").trim() === value);
        case "id":
          return preset.prompts.find((p) => String(p.id) === value);
        default:
          return null;
      }
    }

    function dedupePreserveOrder(arr) {
      const seen = new Set();
      const out = [];
      (Array.isArray(arr) ? arr : []).forEach((v) => {
        if (!seen.has(v)) {
          seen.add(v);
          out.push(v);
        }
      });
      return out;
    }

    function isSelectablePrompt(p, includeBuiltin = false) {
      const identifier = (p.identifier ?? "").trim();
      const idStr = String(p.id ?? "").trim();
      const isBuiltin = PLACEHOLDER_PROMPT_IDS.includes(identifier) || PLACEHOLDER_PROMPT_IDS.includes(idStr);
      if (isBuiltin && !includeBuiltin) return false;
      return !!(p.name ?? "").trim() || isBuiltin;
    }

    function isBuiltinPrompt(p) {
      const identifier = (p.identifier ?? "").trim();
      const idStr = String(p.id ?? "").trim();
      return PLACEHOLDER_PROMPT_IDS.includes(identifier) || PLACEHOLDER_PROMPT_IDS.includes(idStr);
    }

    function getSelectablePrompts(preset, includeBuiltin = false) {
      return (preset?.prompts || []).filter(p => isSelectablePrompt(p, includeBuiltin));
    }

    function getSelectableKeys(preset) {
      const keys = [];
      getSelectablePrompts(preset, true).forEach((p) => {
        const k = getPromptKey(p);
        if (k) keys.push(k);
      });
      return keys;
    }

    function getPresetOrderMap(preset) {
      const map = new Map();
      let idx = 0;
      getSelectablePrompts(preset, true).forEach((p) => {
        const k = getPromptKey(p);
        if (!k) return;
        if (!map.has(k)) map.set(k, idx++);
      });
      return map;
    }

    function sortKeysByPresetOrder(preset, keys) {
      const order = getPresetOrderMap(preset);
      return (Array.isArray(keys) ? keys : [])
        .filter((k) => order.has(k))
        .slice()
        .sort((a, b) => order.get(a) - order.get(b));
    }

    // ========== entryGrouping 双向同步 ==========

    function resolveEntryGroupingIdentifierToPromptKey(preset, raw) {
      const s = String(raw ?? "").trim();
      if (!s) return null;
      if (s.includes(":")) {
        const p = findPromptByKey(preset, s);
        if (p) return getPromptKey(p);
        // 旧数据可能把 identifier 存成了 id:xxx，剥前缀再按 identifier/id/name 找
        const raw = s.substring(s.indexOf(":") + 1);
        const q = (preset?.prompts || []).find(x =>
          String(x?.identifier ?? "").trim() === raw ||
          String(x?.id ?? "").trim() === raw ||
          String(x?.name ?? "").trim() === raw);
        return q ? getPromptKey(q) : null;
      }
      let p = (preset?.prompts || []).find(x => String(x?.identifier ?? "").trim() === s);
      if (p) return getPromptKey(p);
      p = (preset?.prompts || []).find(x => String(x?.id ?? "").trim() === s);
      if (p) return getPromptKey(p);
      p = (preset?.prompts || []).find(x => String(x?.name ?? "").trim() === s);
      if (p) return getPromptKey(p);
      return null;
    }

    // 稳定分组 id：已有 id 沿用；没有的按 名称+成员 确定性生成，落盘后不再变
    function stableGroupId(g, idx) {
      const existing = String(g?.id ?? "").trim();
      if (existing) return existing;
      const seed = `${String(g?.name ?? "分组")}|${(Array.isArray(g?.items) ? g.items : []).join(",")}|${idx}`;
      let h = 5381;
      for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
      return `qp-${h.toString(36)}`;
    }

    function normalizeGroups(groups) {
      if (!Array.isArray(groups)) return [];
      const seenIds = new Set();
      return groups
        .filter((g) => g && typeof g === "object")
        .map((g, idx) => {
          let id = stableGroupId(g, idx);
          while (seenIds.has(id)) id = `${id}-${idx}`;
          seenIds.add(id);
          return {
            id,
            name: String(g.name ?? "分组").trim() || "分组",
            items: dedupePreserveOrder(
              (Array.isArray(g.items) ? g.items : []).map((item) => String(item))
            ),
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            order: Number.isFinite(Number(g.order)) ? Number(g.order) : idx,
          };
        });
    }

    function groupsSourceFingerprint(preset) {
      const ext = preset?.extensions || {};
      try {
        return JSON.stringify([ext.baibaiToolkit?.presetPromptGroups ?? null,
          ext.entryGrouping ?? null, ext.quickPlatterGroups ?? null]);
      } catch (e) { return ""; }
    }

    // 读取优先级：柏宝箱 baibaiToolkit > entryGrouping 成员列表 > entryGrouping 范围
    //              > quickPlatterGroups（旧版）> 旧 settings
    function getGroups(presetName, preset, allKeys) {
      const fp = groupsSourceFingerprint(preset);
      if (groupsCache.has(presetName)) {
        // 外部扩展改了分组且本地没有待落盘修改时，重新解析实现联动
        if (groupsFingerprint.get(presetName) === fp || persistTimers.has(presetName)) {
          return groupsCache.get(presetName);
        }
      }
      let groups = parseBaibaiGroups(preset)
        || parseEntryGroupingMembers(preset, allKeys)
        || parseEntryGrouping(presetName, preset, allKeys);
      if (!groups) {
        const ext = preset?.extensions || {};
        if (Array.isArray(ext.quickPlatterGroups)) groups = normalizeGroups(ext.quickPlatterGroups);
        else if (legacySettings?.presetGroups?.[presetName]) {
          groups = normalizeGroups(legacySettings.presetGroups[presetName]);
        }
      }
      groups = groups || [];
      // items 统一解析为当前 promptKey 格式（兼容旧的无前缀/id: 前缀写法）
      groups.forEach((g) => {
        g.items = dedupePreserveOrder((g.items || [])
          .map((k) => resolveEntryGroupingIdentifierToPromptKey(preset, k) || k));
      });
      // 折叠状态以 localStorage 为准
      groups.forEach((g) => {
        const c = uiState.groupCollapseState?.[presetName]?.[g.name];
        if (c !== undefined) g.collapsed = !!c;
      });
      groupsCache.set(presetName, groups);
      groupsFingerprint.set(presetName, fp);
      return groups;
    }


    // 柏宝箱在原生界面改分组时，先改运行时 oai_settings.extensions，
    // 落盘到预设文件可能延迟；只读预设文件会看不到新增分组。
    // 打开面板/每次渲染前读运行时：运行时 baibai 与缓存/文件都不同且非空时，
    // 以运行时为准采用，并同步回三格式落盘。运行时为空不覆盖文件数据
    // （防 ST 未把 extensions 装进运行时就把分组清掉）。
    async function refreshRuntimeGroups(presetName, preset, allKeys) {
      try {
        if (!presetName || presetName === "in_use") return;
        if (persistTimers.has(presetName)) return; // 本地有待落盘修改，不被运行时旧数据覆盖
        const loadedName = parentWin().TavernHelper?.getLoadedPresetName?.();
        if (!loadedName || loadedName !== presetName) return;
        const mods = await loadStModules();
        if (!mods) return;
        const runtimeExt = mods.openai?.oai_settings?.extensions
          || mods.openai?.promptManager?.serviceSettings?.extensions;
        if (!runtimeExt || typeof runtimeExt !== "object") return;
        const runtimeBaibai = runtimeExt.baibaiToolkit?.presetPromptGroups;
        const hasRuntimeGroups = runtimeBaibai && Array.isArray(runtimeBaibai.groups) && runtimeBaibai.groups.length > 0;
        if (!hasRuntimeGroups) return;
        const runtimeFp = groupsSourceFingerprint({ extensions: runtimeExt });
        const fileFp = groupsSourceFingerprint(preset);
        if (runtimeFp === fileFp) return;               // 与文件一致，无新数据
        if (groupsCache.has(presetName) && groupsFingerprint.get(presetName) === runtimeFp) return; // 已采用过
        const fakePreset = { prompts: preset?.prompts || [], extensions: runtimeExt };
        const groups = parseBaibaiGroups(fakePreset)
          || parseEntryGroupingMembers(fakePreset, allKeys);
        if (!groups || !groups.length) return;
        groups.forEach((g) => {
          g.items = dedupePreserveOrder((g.items || [])
            .map((k) => resolveEntryGroupingIdentifierToPromptKey(preset, k) || k));
          const c = uiState.groupCollapseState?.[presetName]?.[g.name];
          if (c !== undefined) g.collapsed = !!c;
        });
        groupsCache.set(presetName, groups);
        // 指纹记为文件指纹：紧接着的 getGroups 直接返回缓存，不回读旧文件覆盖；
        // persist 落盘后指纹更新为新文件指纹，运行时与文件一致不再重复采用。
        groupsFingerprint.set(presetName, fileFp);
        persistPresetData(presetName, true);
        log("已同步柏宝箱运行时分组:", groups.map((g) => g.name).join(","));
      } catch (e) {
        log("读取运行时分组失败（回退预设文件）:", e);
      }
    }

    // 柏宝箱格式：extensions.baibaiToolkit.presetPromptGroups
    //   { groups:[{id,name,order,collapsed,enabled}], prompts:{<identifier>:{groupId}} }
    function parseBaibaiGroups(preset) {
      const data = preset?.extensions?.baibaiToolkit?.presetPromptGroups;
      if (!data || !Array.isArray(data.groups) || !data.groups.length) return null;
      const promptsMap = (data.prompts && typeof data.prompts === "object") ? data.prompts : {};
      const byId = new Map();
      const groups = data.groups
        .filter((g) => g && typeof g === "object")
        .slice()
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
        .map((g, idx) => {
          const group = {
            id: String(g.id ?? "").trim() || stableGroupId(g, idx),
            name: String(g.name ?? "分组").trim() || "分组",
            items: [],
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            order: Number.isFinite(Number(g.order)) ? Number(g.order) : idx,
          };
          byId.set(group.id, group);
          return group;
        });
      Object.entries(promptsMap).forEach(([identifier, info]) => {
        const group = byId.get(String(info?.groupId ?? ""));
        if (!group) return;
        const key = resolveEntryGroupingIdentifierToPromptKey(preset, identifier);
        if (key) group.items.push(key);
      });
      return groups.length ? groups : null;
    }

    // entryGrouping 成员列表格式：[{id,name,memberIdentifiers:[...]}]
    function parseEntryGroupingMembers(preset, allKeys) {
      const ext = preset?.extensions || {};
      const entryGrouping = Array.isArray(ext.entryGrouping)
        ? ext.entryGrouping
        : Array.isArray(preset?.entryGrouping) ? preset.entryGrouping : null;
      if (!entryGrouping || !entryGrouping.some((g) => Array.isArray(g?.memberIdentifiers))) return null;
      const allKeySet = new Set(Array.isArray(allKeys) ? allKeys : getSelectableKeys(preset));
      const used = new Set();
      const out = entryGrouping
        .filter((g) => g && typeof g === "object")
        .map((g, idx) => {
          const items = dedupePreserveOrder((Array.isArray(g.memberIdentifiers) ? g.memberIdentifiers : [])
            .map((raw) => resolveEntryGroupingIdentifierToPromptKey(preset, raw))
            .filter((k) => k && allKeySet.has(k) && !used.has(k)));
          items.forEach((k) => used.add(k));
          return {
            id: String(g.id ?? "").trim() || stableGroupId({ name: g.name, items }, idx),
            name: String(g.name ?? "分组").trim() || "分组",
            items,
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            order: idx,
          };
        });
      return out.length ? out : null;
    }

    // entryGrouping 区间格式兜底：[{id,name,startIdentifier,endIdentifier,mode}]
    function parseEntryGrouping(presetName, preset, allKeys) {
      const ext = preset?.extensions || {};
      const entryGrouping = Array.isArray(ext.entryGrouping)
        ? ext.entryGrouping
        : Array.isArray(preset?.entryGrouping)
          ? preset.entryGrouping
          : null;
      if (!entryGrouping || !entryGrouping.length) return null;

      const orderedKeys = getSelectablePrompts(preset, true).map(getPromptKey).filter(Boolean);
      const allKeySet = new Set(Array.isArray(allKeys) ? allKeys : orderedKeys);
      const used = new Set();
      const out = [];
      entryGrouping.forEach((g, idx) => {
        const name = String(g?.name ?? "分组").trim() || "分组";
        const startKey = resolveEntryGroupingIdentifierToPromptKey(preset, g?.startIdentifier ?? g?.start_identifier);
        const endKey = resolveEntryGroupingIdentifierToPromptKey(preset, g?.endIdentifier ?? g?.end_identifier);
        if (!startKey || !endKey) return;
        const i0 = orderedKeys.indexOf(startKey);
        const i1 = orderedKeys.indexOf(endKey);
        if (i0 === -1 || i1 === -1) return;
        const items = orderedKeys
          .slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
          .filter((k) => allKeySet.has(k) && !used.has(k));
        if (!items.length) return;
        items.forEach((k) => used.add(k));
        out.push({
          id: String(g?.id ?? "").trim() || stableGroupId({ name, items }, idx),
          name, items, collapsed: !!g?.collapsed, enabled: g?.enabled !== false, order: idx,
        });
      });
      return out.length ? out : null;
    }

    function promptKeyToEntryIdentifier(preset, promptKey) {
      const p = findPromptByKey(preset, promptKey);
      if (!p) return String(promptKey);
      const identifier = String(p.identifier ?? "").trim();
      if (identifier) return identifier;
      const idStr = String(p.id ?? "").trim();
      if (idStr) return idStr;
      const name = String(p.name ?? "").trim();
      if (name) return name;
      return String(promptKey);
    }

    // entryGrouping 双写：memberIdentifiers（成员列表）+ 起止范围，兼容两类读取方
    function groupsToEntryGrouping(preset, groups) {
      return normalizeGroups(groups).map((g) => {
        const orderedKeys = sortKeysByPresetOrder(preset, g.items || []);
        const memberIdentifiers = orderedKeys.map((k) => promptKeyToEntryIdentifier(preset, k));
        return {
          id: g.id,
          name: g.name,
          memberIdentifiers,
          startIdentifier: memberIdentifiers[0] ?? "",
          endIdentifier: memberIdentifiers[memberIdentifiers.length - 1] ?? "",
          mode: "inclusive",
        };
      });
    }

    // 柏宝箱格式：extensions.baibaiToolkit.presetPromptGroups
    function groupsToBaibai(preset, groups) {
      const normalized = normalizeGroups(groups);
      const prompts = {};
      normalized.forEach((g) => {
        (g.items || []).forEach((k) => {
          prompts[promptKeyToEntryIdentifier(preset, k)] = { groupId: g.id };
        });
      });
      return {
        version: 1,
        groups: normalized.map((g, idx) => ({
          id: g.id,
          name: g.name,
          order: idx,
          collapsed: !!g.collapsed,
          enabled: g.enabled !== false,
        })),
        prompts,
      };
    }

    // 运行时同步：柏宝箱等扩展读的是运行时 oai_settings.extensions 且有自己的
    // 分组缓存（只在预设切换/导入/改名/删除事件时重读），只写预设文件它看不到，
    // 甚至会用旧缓存把我们的修改覆盖回去。所以落盘后还要：
    // 1) 把三格式写进 oai_settings / promptManager.serviceSettings 的 extensions；
    // 2) 发 OAI_PRESET_IMPORT_READY 让柏宝箱清掉分组缓存重读；
    // 3) 发 OAI_PRESET_CHANGED_AFTER 让它刷新预设列表 UI。
    // 全部 try/catch，拿不到 ST 模块时静默跳过（预设文件已落盘，切换预设后仍生效）。
    let stModulesPromise = null;
    function loadStModules() {
      if (!stModulesPromise) {
        stModulesPromise = (async () => {
          const w = parentWin();
          const bases = ["/", ""];
          try {
            const dir = w.location.pathname.replace(/[^/]*$/, "");
            if (dir && dir !== "/") bases.unshift(dir);
          } catch (e) {}
          let openai = null, script = null;
          for (const base of bases) {
            if (!openai) { try { openai = await import(base + "scripts/openai.js"); } catch (e) {} }
            if (!script) { try { script = await import(base + "script.js"); } catch (e) {} }
            if (openai && script) break;
          }
          return (openai || script) ? { openai, script } : null;
        })().catch(() => null);
      }
      return stModulesPromise;
    }

    async function syncRuntimePresetExtensions(presetName, normalized) {
      try {
        const loadedName = parentWin().TavernHelper?.getLoadedPresetName?.();
        if (!loadedName || loadedName !== presetName) return;
        const preset = getPresetSafe("in_use") || getPresetSafe(presetName);
        if (!preset) return;
        const baibai = groupsToBaibai(preset, normalized);
        const entryGrouping = groupsToEntryGrouping(preset, normalized);
        const qpGroups = normalized.map(({ id, name, items, collapsed }) => ({ id, name, items, collapsed }));
        const mods = await loadStModules();
        if (!mods) return;
        const targets = [mods.openai?.oai_settings, mods.openai?.promptManager?.serviceSettings];
        for (const target of targets) {
          if (!target || typeof target !== "object") continue;
          if (!target.extensions || typeof target.extensions !== "object") target.extensions = {};
          target.extensions.baibaiToolkit = {
            ...(target.extensions.baibaiToolkit || {}),
            presetPromptGroups: JSON.parse(JSON.stringify(baibai)),
          };
          target.extensions.entryGrouping = JSON.parse(JSON.stringify(entryGrouping));
          target.extensions.quickPlatterGroups = JSON.parse(JSON.stringify(qpGroups));
          delete target.extensions.entry_grouping;
        }
        const eventSource = mods.script?.eventSource;
        const event_types = mods.script?.event_types;
        if (eventSource?.emit && event_types) {
          if (event_types.OAI_PRESET_IMPORT_READY) {
            await eventSource.emit(event_types.OAI_PRESET_IMPORT_READY, {
              presetName,
              data: { extensions: { baibaiToolkit: { presetPromptGroups: JSON.parse(JSON.stringify(baibai)) }, entryGrouping: JSON.parse(JSON.stringify(entryGrouping)) } },
            });
          }
          if (event_types.OAI_PRESET_CHANGED_AFTER) {
            await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER);
          }
        }
      } catch (e) {
        log("运行时同步分组失败（预设文件已落盘）:", e);
      }
    }

    // 把分组写回预设文件（节流合并，同一预设 800ms 内多次修改只写一次）
    function persistPresetData(presetName, immediate = false) {
      if (!presetName || presetName === "in_use") return;
      if (persistTimers.has(presetName)) clearTimeout(persistTimers.get(presetName));
      persistTimers.set(presetName, setTimeout(async () => {
        persistTimers.delete(presetName);
        if (!parentWin().TavernHelper?.updatePresetWith) return;
        const groups = groupsCache.get(presetName);
        let lastNormalized = null;
        const writeFn = (preset) => {
          if (!preset.extensions) preset.extensions = {};
          if (groups) {
            const normalized = normalizeGroups(groups);
            lastNormalized = normalized;
            // 三格式同步：柏宝箱 / entryGrouping / 旧版 quickPlatterGroups
            preset.extensions.baibaiToolkit = {
              ...(preset.extensions.baibaiToolkit || {}),
              presetPromptGroups: groupsToBaibai(preset, normalized),
            };
            preset.extensions.entryGrouping = groupsToEntryGrouping(preset, normalized);
            preset.extensions.quickPlatterGroups = normalized.map(
              ({ id, name, items, collapsed }) => ({ id, name, items, collapsed })
            );
            groupsFingerprint.set(presetName, groupsSourceFingerprint(preset));
          }
          delete preset.extensions.entry_grouping;
          return preset;
        };
        try {
          await parentWin().TavernHelper.updatePresetWith(presetName, writeFn);
          const loadedName = parentWin().TavernHelper.getLoadedPresetName?.();
          if (loadedName === presetName) {
            await parentWin().TavernHelper.updatePresetWith("in_use", writeFn);
          }
          if (lastNormalized) await syncRuntimePresetExtensions(presetName, lastNormalized);
        } catch (e) {
          log("保存分组到预设失败:", e);
        }
      }, immediate ? 0 : 800));
    }

    // ========== 设置持久化（UI 状态 localStorage + 旧数据迁移） ==========

    let uiSaveTimer = null;
    function saveUiState() {
      if (uiSaveTimer) clearTimeout(uiSaveTimer);
      uiSaveTimer = setTimeout(() => {
        try { localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(uiState)); } catch (e) {}
      }, 600);
    }
    // 旧代码里 saveSettings() 的调用点大多是 UI 状态变更，统一走 localStorage 节流保存
    function saveSettings() { saveUiState(); }

    function loadUiState() {
      try {
        const raw = localStorage.getItem(UI_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          uiState = {
            fontSizeLevel: Number(parsed.fontSizeLevel) || 0,
            quickMenuState: parsed.quickMenuState || {},
            groupCollapseState: parsed.groupCollapseState || {},
          };
          return;
        }
      } catch (e) {}
      // 首次：从旧数据里捞 UI 状态
      if (legacySettings) {
        uiState.fontSizeLevel = Number(legacySettings.fontSizeLevel) || 0;
        uiState.quickMenuState = legacySettings.quickMenuState || {};
        uiState.groupCollapseState = legacySettings.groupCollapseState || {};
        saveUiState();
      }
    }

    function loadLegacySettings() {
      try {
        const ctx = getContext();
        if (ctx?.extensionSettings?.presetTagger) {
          legacySettings = ctx.extensionSettings.presetTagger;
          return;
        }
      } catch (e) {}
      try {
        const raw = localStorage.getItem(LEGACY_LS_KEY);
        if (raw) legacySettings = JSON.parse(raw);
      } catch (e) {}
    }

    // 把旧分组逐预设迁入预设 extensions；全部成功才清理旧键
    async function migrateLegacySettings() {
      if (!legacySettings) return;
      const names = Object.keys(legacySettings.presetGroups || {});
      if (!names.length) { await cleanupLegacySettings(); return; }
      if (!parentWin().TavernHelper?.updatePresetWith) return;
      let allOk = true;
      for (const name of names) {
        try {
          const preset = parentWin().TavernHelper.getPreset(name);
          if (!preset) { allOk = false; continue; }
          const ext = preset.extensions || {};
          const hasNew = Array.isArray(ext.quickPlatterGroups) || Array.isArray(ext.entryGrouping) || !!ext.baibaiToolkit?.presetPromptGroups;
          if (hasNew) continue; // 已有新数据，不覆盖
          if (legacySettings.presetGroups?.[name]) {
            groupsCache.set(name, normalizeGroups(legacySettings.presetGroups[name]));
          }
          persistPresetData(name);
        } catch (e) { allOk = false; log("迁移预设失败:", name, e); }
      }
      if (allOk) {
        // 等节流写入落盘后再清理旧键
        setTimeout(() => cleanupLegacySettings(), 1500);
      } else {
        log("部分预设未迁移，保留旧数据下次重试");
      }
    }

    async function cleanupLegacySettings() {
      try {
        const ctx = getContext();
        if (ctx?.extensionSettings?.presetTagger) {
          delete ctx.extensionSettings.presetTagger;
          if (ctx.saveExtensionSettings) await ctx.saveExtensionSettings();
        }
      } catch (e) { log("清理旧设置失败:", e); return; }
      try { localStorage.removeItem(LEGACY_LS_KEY); } catch (e) {}
      legacySettings = null;
      log("旧 presetTagger 设置已迁移并清理");
    }

    // 性能：不再全量 getPreset 所有预设。下拉只取名字，面板只读当前预设。
    function getPresetNamesSafe() {
      try { return parentWin().TavernHelper.getPresetNames() || []; } catch (e) { return []; }
    }
    function getPresetSafe(name) {
      try { return parentWin().TavernHelper.getPreset(name); } catch (e) { return null; }
    }
    function invalidateCache() {
      groupsCache.clear();
      groupsFingerprint.clear();
    }

    function applyFontSize() {
      const p$ = parent$();
      const $targets = p$(`#${QUICK_MENU_ID}, #${EDITOR_ID}`);
      if ($targets.length) $targets.css("font-size", `${14 + uiState.fontSizeLevel}px`);
    }

    function changeFontSize(delta) {
      uiState.fontSizeLevel = clamp(uiState.fontSizeLevel + delta, -3, 5);
      applyFontSize();
      saveSettings();
    }

    async function switchPreset(presetName) {
      if (!parentWin().TavernHelper?.loadPreset) {
        toastr.error("无法切换预设：API不可用");
        return false;
      }
      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (presetName === loadedName) {
          toastr.info(`当前已是 "${presetName}"`);
          return false;
        }
        toastr.info(`正在切换到 "${presetName}"...`);
        await parentWin().TavernHelper.loadPreset(presetName);
        invalidateCache();
        toastr.success(`已切换到 "${presetName}"`);
        return true;
      } catch (e) {
        toastr.error(`切换预设失败: ${e.message || "未知错误"}`);
        return false;
      }
    }

    async function togglePromptState(promptKey, isEnabled) {
      if (!parentWin().TavernHelper?.updatePresetWith) return;
      try {
        await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
          const prompt = findPromptByKey(preset, promptKey);
          if (prompt) prompt.enabled = isEnabled;
          return preset;
        });
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (loadedName) {
          await parentWin().TavernHelper.updatePresetWith(loadedName, (preset) => {
            const prompt = findPromptByKey(preset, promptKey);
            if (prompt) prompt.enabled = isEnabled;
            return preset;
          });
        }
      } catch (e) {
        log("切换状态出错:", e);
      }
    }

    async function toggleMultiplePrompts(promptKeys, isEnabled) {
      if (!parentWin().TavernHelper?.updatePresetWith || !promptKeys.length) return;
      try {
        const keySet = new Set(promptKeys);
        await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
          preset.prompts.forEach((p) => {
            const key = getPromptKey(p);
            if (keySet.has(key)) p.enabled = isEnabled;
          });
          return preset;
        });
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (loadedName) {
          await parentWin().TavernHelper.updatePresetWith(loadedName, (preset) => {
            preset.prompts.forEach((p) => {
              const key = getPromptKey(p);
              if (keySet.has(key)) p.enabled = isEnabled;
            });
            return preset;
          });
        }
      } catch (e) {
        log("批量切换出错:", e);
      }
    }

    async function updatePromptInPreset(presetName, promptKey, newName, newContent) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法保存：API不可用");
        return false;
      }
      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        await parentWin().TavernHelper.updatePresetWith(presetName, (preset) => {
          const prompt = findPromptByKey(preset, promptKey);
          if (prompt) {
            if (newName !== undefined && newName !== null) prompt.name = newName;
            if (newContent !== undefined && newContent !== null) prompt.content = newContent;
          }
          return preset;
        });
        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
            const prompt = findPromptByKey(preset, promptKey);
            if (prompt) {
              if (newName !== undefined && newName !== null) prompt.name = newName;
              if (newContent !== undefined && newContent !== null) prompt.content = newContent;
            }
            return preset;
          });
        }
        invalidateCache();
        return true;
      } catch (e) {
        toastr.error("保存失败: " + e.message);
        return false;
      }
    }

    function clonePromptData(prompt) {
      try {
        if (typeof structuredClone === "function") return structuredClone(prompt);
      } catch (e) {}
      return JSON.parse(JSON.stringify(prompt));
    }

    function makeDuplicatePrompt(prompt) {
      const copy = clonePromptData(prompt);

      if (copy.identifier !== undefined && String(copy.identifier).trim()) {
        copy.identifier = `${String(copy.identifier).trim()}_copy_${Date.now()}`;
      } else {
        copy.id = `copy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      }

      const baseName = String(copy.name || copy.identifier || "未命名").trim() || "未命名";
      copy.name = `${baseName}（副本）`;

      return copy;
    }

    async function duplicatePromptInPreset(presetName, promptKey) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法复制：API不可用");
        return false;
      }

      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        let duplicatedKey = null;

        const duplicateFn = (preset) => {
          if (!Array.isArray(preset.prompts)) return preset;

          const prompt = findPromptByKey(preset, promptKey);
          if (!prompt) return preset;

          const idx = preset.prompts.indexOf(prompt);
          if (idx < 0) return preset;

          const copy = makeDuplicatePrompt(prompt);
          duplicatedKey = getPromptKey(copy);

          preset.prompts.splice(idx + 1, 0, copy);
          return preset;
        };

        await parentWin().TavernHelper.updatePresetWith(presetName, duplicateFn);

        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", duplicateFn);
        }

        const groups = getGroups(presetName, getPresetSafe(presetName), null);
        if (duplicatedKey && Array.isArray(groups)) {
          groups.forEach((group) => {
            if (!Array.isArray(group.items)) return;
            const idx = group.items.indexOf(promptKey);
            if (idx >= 0) group.items.splice(idx + 1, 0, duplicatedKey);
          });
          persistPresetData(presetName);
        }

        invalidateCache();
        return duplicatedKey || true;
      } catch (e) {
        toastr.error("复制失败: " + e.message);
        return false;
      }
    }

    async function deletePromptFromPreset(presetName, promptKey) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法删除：API不可用");
        return false;
      }

      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        const prompt = findPromptByKey(activeData, promptKey) || findPromptByKey(getPresetSafe(presetName), promptKey);

        if (prompt && isBuiltinPrompt(prompt)) {
          toastr.warning("内置条目不允许删除");
          return false;
        }

        const deleteFn = (preset) => {
          if (!Array.isArray(preset.prompts)) return preset;
          preset.prompts = preset.prompts.filter((p) => getPromptKey(p) !== promptKey);
          return preset;
        };

        await parentWin().TavernHelper.updatePresetWith(presetName, deleteFn);

        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", deleteFn);
        }

        {
          const groups = getGroups(presetName, getPresetSafe(presetName), null);
          groups.forEach((group) => {
            if (Array.isArray(group.items)) group.items = group.items.filter((k) => k !== promptKey);
          });
          groupsCache.set(presetName, groups.filter((g) => g.items.length > 0));
          persistPresetData(presetName);
        }

        manageSelected.delete(promptKey);

        invalidateCache();
        return true;
      } catch (e) {
        toastr.error("删除失败: " + e.message);
        return false;
      }
    }

    async function reorderPromptsInPreset(presetName, newOrderKeys) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法保存：API不可用");
        return false;
      }
      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();

        const reorderFn = (preset) => {
          if (!Array.isArray(preset.prompts)) return preset;

          // 建立 newOrderKeys 的目标顺序索引
          const keyToNewOrder = new Map();
          newOrderKeys.forEach((k, i) => keyToNewOrder.set(k, i));

          // 找出原数组中属于 newOrderKeys 的条目及其原始位置
          const slots = []; // 原数组中这些条目占据的位置索引
          const items = []; // 对应的 prompt 对象

          preset.prompts.forEach((p, idx) => {
            const key = getPromptKey(p);
            if (key && keyToNewOrder.has(key)) {
              slots.push(idx);
              items.push({ prompt: p, newOrder: keyToNewOrder.get(key) });
            }
          });

          // 按新顺序排列
          items.sort((a, b) => a.newOrder - b.newOrder);

          // 把排好序的条目填回原来的槽位，其他条目完全不动
          slots.forEach((slotIdx, i) => {
            preset.prompts[slotIdx] = items[i].prompt;
          });

          return preset;
        };

        await parentWin().TavernHelper.updatePresetWith(presetName, reorderFn);

        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", reorderFn);
        }

        invalidateCache();
        return true;
      } catch (e) {
        toastr.error("保存排序失败: " + e.message);
        return false;
      }
    }

    function openPromptEditor(promptKey, sourcePresetName, callback) {
      const p$ = parent$();
      const pDoc = parentWin().document;
      const loadedName = parentWin().TavernHelper.getLoadedPresetName();
      const targetPresetName = sourcePresetName || loadedName;

      let prompt = null;
      if (targetPresetName === loadedName) {
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        prompt = findPromptByKey(activeData, promptKey);
      }
      if (!prompt) {
        const preset = getPresetSafe(targetPresetName);
        prompt = findPromptByKey(preset, promptKey);
      }
      if (!prompt) {
        toastr.error("未找到该条目");
        return;
      }

      let $overlay = p$(`#${EDITOR_ID}`);
      if (!$overlay.length) {
        $overlay = p$(`<div id="${EDITOR_ID}" class="pt-overlay" style="display:flex"></div>`);
        pDoc.body.appendChild($overlay[0]);
      } else $overlay.css("display", "flex");

      const identifierHtml = prompt.identifier
        ? `<div class="pt-editor-field"><label>标识符</label><input type="text" class="pt-editor-identifier" value="${escapeHtml(prompt.identifier)}" readonly></div>`
        : "";

      const $content = p$(`
        <div class="pt-editor-content">
          <div class="pt-editor-header"><button class="pt-editor-close" type="button">×</button></div>
          <div class="pt-editor-body">
            ${identifierHtml}
            <div class="pt-editor-field"><label>名称</label><input type="text" class="pt-editor-name" value="${escapeHtml(prompt.name || "")}"></div>
            <div class="pt-editor-field pt-editor-field-content"><label>内容</label><textarea class="pt-editor-textarea">${escapeHtml(prompt.content || "")}</textarea></div>
          </div>
          <div class="pt-editor-footer"><button class="pt-btn-save" type="button">保存</button></div>
        </div>
      `);

      $overlay.empty().append($content);
      applyFontSize();
      $content.find(".pt-editor-close").click(() => $overlay.hide());
      $content.find(".pt-btn-save").click(async () => {
        const newName = $content.find(".pt-editor-name").val().trim();
        const newContent = $content.find(".pt-editor-textarea").val();
        if (!newName) {
          toastr.warning("名称不能为空");
          return;
        }
        const success = await updatePromptInPreset(targetPresetName, promptKey, newName, newContent);
        if (success) {
          toastr.success("已保存");
          $overlay.hide();
          invalidateCache();
          if (typeof callback === "function") callback();
          else {
            // 编辑后保持滚动到编辑的条目位置
            // promptKey 用的是 identifier，不会因为改名而变
            if (!uiState.quickMenuState) uiState.quickMenuState = {};
            uiState.quickMenuState[targetPresetName] = {
              ...(uiState.quickMenuState[targetPresetName] || {}),
              anchorKey: promptKey,
            };
            renderQuickMenu();
          }
        }
      });
      $overlay.off("click.closeEditor").on("click.closeEditor", function (e) {
        if (e.target === this) $overlay.hide();
      });
    }

    // ========== 分组管理（在B界面内操作） ==========

    function createGroup(presetName) {
      const name = (prompt("请输入分组名称:") || "").trim();
      if (!name) return;
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      if (groups.some((g) => g.name === name)) { toastr.warning("已有同名分组"); return; }
      groups.push({ id: `qp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name, items: [], collapsed: false, enabled: true, order: groups.length });
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      renderQuickMenu();
      toastr.success(`已创建分组「${name}」，左滑条目进管理模式，选中后点分组的「移入」`);
    }

    // 把管理模式选中的条目移入目标分组（groupIndex=-1 表示移出分组）
    function assignSelectedToGroup(presetName, groupIndex) {
      if (!manageSelected.size) { toastr.info("先选中条目"); return; }
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      groups.forEach((g) => { g.items = (g.items || []).filter((k) => !manageSelected.has(k)); });
      if (groupIndex >= 0 && groups[groupIndex]) {
        groups[groupIndex].items = dedupePreserveOrder([...(groups[groupIndex].items || []), ...manageSelected]);
      }
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      const n = manageSelected.size;
      manageSelected = new Set();
      rangeSelectMode = false;
      rangeAnchorKey = null;
      renderQuickMenu();
      toastr.success(groupIndex >= 0 ? `已移入 ${n} 项` : `已移出分组 ${n} 项`);
    }

    // 重命名分组：只改名，id/条目不变，三格式同步落盘
    function renameGroup(presetName, groupIndex) {
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      const group = groups[groupIndex];
      if (!group) return;
      const name = (prompt("请输入新的分组名称:", group.name) || "").trim();
      if (!name || name === group.name) return;
      if (groups.some((g, i) => i !== groupIndex && g.name === name)) { toastr.warning("已有同名分组"); return; }
      group.name = name;
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      renderQuickMenu();
      toastr.success(`已重命名为「${name}」`);
    }

    // 删除分组：只删分组，条目回未分组，三格式同步落盘
    function deleteGroup(presetName, groupIndex) {
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      const group = groups[groupIndex];
      if (!group) return;
      const n = (group.items || []).length;
      if (!window.confirm(`确定删除分组「${group.name}」吗？组内 ${n} 个条目不会被删除，会回到未分组。`)) return;
      groups.splice(groupIndex, 1);
      groups.forEach((g, i) => { g.order = i; });
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      renderQuickMenu();
      toastr.success(`已删除分组「${group.name}」`);
    }

    // ========== Quick Menu 主渲染 ==========

    function updateGroupToggleBtn($group) {
      const total = $group.find(".pt-quick-toggle").length;
      const checked = $group.find(".pt-quick-toggle:checked").length;
      const $btn = $group.find(".pt-quick-group-toggle-all-btn");
      const $icon = $btn.find(".pt-quick-group-toggle-all");

      $icon.removeClass("fa-square fa-square-check fa-square-minus");
      $btn.removeClass("pt-all-checked pt-partial-checked pt-none-checked");

      if (total === 0 || checked === 0) {
        $icon.addClass("fa-square");
        $btn.addClass("pt-none-checked");
      } else if (checked === total) {
        $icon.addClass("fa-square-check");
        $btn.addClass("pt-all-checked");
      } else {
        $icon.addClass("fa-square-minus");
        $btn.addClass("pt-partial-checked");
      }
    }

    function updateAllQuickMenuIcons() {
      parent$()(`#${QUICK_MENU_ID} .pt-quick-group`).each(function () {
        updateGroupToggleBtn(parent$()(this));
      });
    }

    async function renderQuickMenu() {
      const p$ = parent$();
      const $menu = p$(`#${QUICK_MENU_ID}`);

      // 重渲染前锚定当前位置：记录内容区 scrollTop + 第一个可见条目相对内容区
      // 顶部的偏移，渲染后按锚点条目纠正，进出管理模式/移入移出不跳顶。
      const $oldContent = $menu.find(".pt-quick-menu-content");
      let scrollAnchor = null;
      if ($oldContent.length && $oldContent.find(".pt-quick-item").length) {
        const contentEl = $oldContent[0];
        const contentTop = contentEl.getBoundingClientRect().top;
        let anchorKey = null, anchorDelta = 0;
        $oldContent.find(".pt-quick-item").each(function () {
          const r = this.getBoundingClientRect();
          if (r.bottom > contentTop) {
            anchorKey = p$(this).data("prompt-key");
            anchorDelta = r.top - contentTop;
            return false;
          }
        });
        scrollAnchor = { scrollTop: $oldContent.scrollTop(), anchorKey, anchorDelta };
      }

      const loadedName = parentWin().TavernHelper.getLoadedPresetName();
      const activeData = parentWin().TavernHelper.getPreset("in_use");
      const loadedPresetData = getPresetSafe(loadedName) || activeData;


      // --- 顶部栏：左边工具按钮 + 右边预设选择器 ---
      $menu.html(`
        <div class="pt-quick-topbar">
          <div class="pt-quick-topbar-tools">
            <button class="pt-quick-create-group-btn pt-action-btn" type="button" title="新建分组">
              <i class="fa-solid fa-folder-plus"></i>
            </button>
            <button class="pt-quick-font-minus pt-action-btn" type="button" title="缩小字号">A-</button>
            <button class="pt-quick-font-plus pt-action-btn" type="button" title="放大字号">A+</button>
          </div>
          <button class="pt-quick-preset-btn" type="button" title="切换预设">
            <i class="fa-solid fa-sliders"></i>
            <span class="pt-quick-preset-name">${escapeHtml(loadedName)}</span>
            <i class="fa-solid fa-chevron-down pt-quick-preset-arrow"></i>
          </button>
          <div class="pt-quick-preset-dropdown" style="display:none;"></div>
        </div>
        ${manageMode ? `<div class="pt-quick-manage-hint">
          <div class="pt-quick-manage-row">
            <span class="pt-quick-manage-text">${manageSelected.size > 0 ? `已选${manageSelected.size}项，点分组「移入」或目标位置移动` : '选中条目后点分组「移入」'}</span>
            <div class="pt-quick-manage-btns">
              <button class="pt-quick-manage-cancel" type="button" ${manageSelected.size > 0 ? '' : 'disabled'}>取消选择</button>
              <button class="pt-quick-manage-exit" type="button">退出管理</button>
            </div>
          </div>
          <div class="pt-quick-manage-row pt-quick-batch-row">
            <button class="pt-quick-batch-btn" data-batch="ungrouped" type="button">全选未分组</button>
            <button class="pt-quick-batch-btn" data-batch="invert" type="button">反选</button>
            <button class="pt-quick-batch-btn ${rangeSelectMode ? 'active' : ''}" data-batch="range" type="button">${rangeSelectMode ? (rangeAnchorKey ? '点终点条目' : '点起点条目') : '区间选择'}</button>
          </div>
        </div>` : ''}
        <div class="pt-quick-menu-content"><span class="pt-quick-menu-placeholder">加载中...</span></div>
      `);

      const $content = $menu.find(".pt-quick-menu-content");

      if (!activeData) {
        $content.html('<span class="pt-quick-menu-placeholder">预设数据不可用</span>');
        return;
      }

      const allPrompts = getSelectablePrompts(activeData, true);
      const allKeys = allPrompts.map(p => getPromptKey(p)).filter(Boolean);
      lastRenderKeys = allKeys.slice();

      // --- 分组（先同步柏宝箱运行时改动，再读；顺序仍按当前 in_use） ---
      await refreshRuntimeGroups(loadedName, loadedPresetData, allKeys);
      const groups = getGroups(loadedName, loadedPresetData, allKeys);
      const groupedKeySet = new Set();

      // 对每个分组的 items 按预设顺序排序
      const orderMap = getPresetOrderMap(activeData);
      groups.forEach(g => {
        if (Array.isArray(g.items)) {
          g.items = g.items.filter(k => orderMap.has(k)).sort((a, b) => orderMap.get(a) - orderMap.get(b));
          g.items.forEach(k => groupedKeySet.add(k));
        }
      });

      // 分组本身也按其第一个条目在预设中的位置排序
      groups.sort((a, b) => {
        const aFirst = (a.items || [])[0];
        const bFirst = (b.items || [])[0];
        const aIdx = aFirst ? (orderMap.get(aFirst) ?? Infinity) : Infinity;
        const bIdx = bFirst ? (orderMap.get(bFirst) ?? Infinity) : Infinity;
        return aIdx - bIdx;
      });

      let itemsHtml = "";
      const promptMap = new Map();
      allPrompts.forEach((pr) => { const k = getPromptKey(pr); if (k && !promptMap.has(k)) promptMap.set(k, pr); });

      const renderItem = (key, prompt) => {
        const isManageSelected = manageSelected.has(key);
        const isBuiltin = isBuiltinPrompt(prompt);
        const selectedClass = isManageSelected ? "pt-quick-item-manage-selected" : "";

        if (manageMode) {
          return `<div class="pt-quick-item ${selectedClass}" data-prompt-key="${escapeHtml(key)}">
            <span class="pt-quick-item-name" data-prompt-key="${escapeHtml(key)}" data-preset-name="${escapeHtml(loadedName)}">${escapeHtml(prompt.name || prompt.identifier || "未命名")}</span>
            ${isBuiltin ? '<span class="pt-builtin-badge"><i class="fa-solid fa-cube"></i></span>' : ''}
            <button class="pt-quick-copy-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="复制条目">
              <i class="fa-solid fa-copy"></i>
            </button>
            ${!isBuiltin ? `
            <button class="pt-quick-delete-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="删除条目">
              <i class="fa-solid fa-trash"></i>
            </button>` : ""}
            <button class="pt-quick-select-btn ${isManageSelected ? 'active' : ''}" data-prompt-key="${escapeHtml(key)}" type="button" title="选中">
              <i class="fa-solid ${isManageSelected ? 'fa-square-check' : 'fa-square'}"></i>
            </button>
          </div>`;
        } else {
          return `<div class="pt-quick-item" data-prompt-key="${escapeHtml(key)}">
            <span class="pt-quick-item-name" data-prompt-key="${escapeHtml(key)}" data-preset-name="${escapeHtml(loadedName)}">${escapeHtml(prompt.name || prompt.identifier || "未命名")}</span>
            ${isBuiltin ? '<span class="pt-builtin-badge"><i class="fa-solid fa-cube"></i></span>' : ''}
            <input type="checkbox" class="pt-quick-toggle" data-prompt-key="${escapeHtml(key)}" ${prompt.enabled ? "checked" : ""}/>
          </div>`;
        }
      };

      if (groups.length) {
        groups.forEach((group, index) => {
          let inner = "";
          (group.items || []).forEach(key => {
            const p = promptMap.get(key);
            if (!p) return;
            inner += renderItem(key, p);
          });

          if (!inner) inner = '<span class="pt-quick-menu-placeholder">空分组（管理模式选中条目后点「移入」）</span>';

          itemsHtml += `
            <div class="pt-quick-group" data-preset-name="${escapeHtml(loadedName)}" data-group-index="${index}">
              <div class="pt-quick-group-header ${group.collapsed ? "collapsed" : ""}">
                <div class="pt-quick-group-title"><span>${escapeHtml(group.name)}</span></div>
                <div class="pt-quick-group-actions">
                  ${manageMode ? `<button class="pt-quick-group-icon-btn pt-quick-group-rename-btn" data-group-index="${index}" type="button" title="重命名分组"><i class="fa-solid fa-pen"></i></button><button class="pt-quick-group-icon-btn pt-quick-group-delete-btn" data-group-index="${index}" type="button" title="删除分组（条目不删）"><i class="fa-solid fa-trash"></i></button><button class="pt-quick-group-assign-btn" data-group-index="${index}" type="button">移入</button>` : ''}
                  <span class="pt-quick-group-toggle-all-btn" title="全部开启/关闭" style="visibility:${manageMode ? 'hidden' : 'visible'}"><i class="fa-regular fa-square pt-quick-group-toggle-all"></i></span>
                  <i class="fa-solid fa-chevron-down ${group.collapsed ? "fa-rotate-270" : ""}"></i>
                </div>
              </div>
              <div class="pt-quick-group-body ${group.collapsed ? "collapsed" : ""}">${inner}</div>
            </div>
          `;
        });

        const ungroupedKeys = allKeys.filter(k => !groupedKeySet.has(k));
        lastUngroupedKeys = ungroupedKeys.slice();
        let ungroupedInner = "";
        ungroupedKeys.forEach(key => {
          const p = promptMap.get(key);
          if (!p) return;
          ungroupedInner += renderItem(key, p);
        });

        if (ungroupedInner) {
          itemsHtml += `<div class="pt-quick-divider">未分组${manageMode ? ' <button class="pt-quick-group-assign-btn" data-group-index="-1" type="button">移出分组</button>' : ''}</div>${ungroupedInner}`;
        }
      } else {
        lastUngroupedKeys = allKeys.slice();
        allPrompts.forEach(prompt => {
          const key = getPromptKey(prompt);
          if (!key) return;
          itemsHtml += renderItem(key, prompt);
        });
      }

      // 可见条目 = 展开组内条目 + 未分组（无分组时全部）；批量选择只作用于可见
      if (groups.length) {
        const visibleSet = new Set(lastUngroupedKeys);
        groups.forEach((g) => { if (!g.collapsed) (g.items || []).forEach((k) => visibleSet.add(k)); });
        lastVisibleKeys = allKeys.filter((k) => visibleSet.has(k));
      } else {
        lastVisibleKeys = allKeys.slice();
      }

      $content.html(itemsHtml || '<span class="pt-quick-menu-placeholder">暂无条目</span>');
      applyFontSize();
      if (!manageMode) updateAllQuickMenuIcons();

      // 恢复滚动：优先保持重渲染前的位置（锚点条目纠正），
      // 其次一次性 anchorKey（编辑/复制后定位，用完即清），最后上次保存位置。
      const st = uiState.quickMenuState?.[loadedName];
      if (scrollAnchor) {
        $content.scrollTop(scrollAnchor.scrollTop);
        if (scrollAnchor.anchorKey) {
          const $a = $content.find(`.pt-quick-item[data-prompt-key="${String(scrollAnchor.anchorKey).replace(/"/g, '\\"')}"]`).first();
          if ($a.length && $a.is(":visible")) {
            const delta = $a[0].getBoundingClientRect().top
              - $content[0].getBoundingClientRect().top - scrollAnchor.anchorDelta;
            if (Math.abs(delta) > 1) $content.scrollTop($content.scrollTop() + delta);
          }
        }
      } else if (st?.anchorKey) {
        const $anchor = $content.find(`.pt-quick-item-name[data-prompt-key="${String(st.anchorKey).replace(/"/g, '\\"')}"]`).first();
        if ($anchor.length) $anchor[0].scrollIntoView({ block: "center" });
        else if (Number.isFinite(st.scrollTop)) $content.scrollTop(st.scrollTop);
        delete st.anchorKey;
      } else if (Number.isFinite(st?.scrollTop)) {
        $content.scrollTop(st.scrollTop);
      }

      $content.off("scroll.ptQuick").on("scroll.ptQuick", () => {
        if (!uiState.quickMenuState) uiState.quickMenuState = {};
        const prev = uiState.quickMenuState[loadedName] || {};
        uiState.quickMenuState[loadedName] = { ...prev, scrollTop: $content.scrollTop() };
        saveSettings();
      });
    }

    // ========== 事件绑定 ==========

    function bindEvents() {
      const p$ = parent$();
      const $body = p$("body", parentWin().document);
      const $quickOverlay = p$(`.${QUICK_OVER_ID}`);

      $body.off(".ptEvent");
      $quickOverlay.off(".ptEvent");

      // --- 关闭 ---
      $quickOverlay.on("click.ptEvent touchend.ptEvent", function (e) {
        if (e.target === this) {
          manageMode = false;
          manageSelected = new Set();
          saveSettings();
          p$(this).hide();
        }
      });

      // --- 预设下拉 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-preset-btn`, function (e) {
        e.preventDefault();
        e.stopPropagation();
        const $dropdown = p$(`#${QUICK_MENU_ID} .pt-quick-preset-dropdown`);
        if ($dropdown.is(":visible")) {
          $dropdown.hide();
          return;
        }
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        let html = "";
        for (const name of getPresetNamesSafe()) {
          if (name === "in_use") continue;
          const isCurrent = name === loadedName;
          html += `<div class="pt-quick-preset-dropdown-item ${isCurrent ? 'pt-current' : ''}" data-preset-name="${escapeHtml(name)}">${escapeHtml(name)}</div>`;
        }
        $dropdown.html(html || "<div style='padding:10px;text-align:center;'>无预设</div>").show();
      });

      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-preset-dropdown-item`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        const name = p$(this).data("preset-name");
        p$(`#${QUICK_MENU_ID} .pt-quick-preset-dropdown`).hide();
        const switched = await switchPreset(name);
        if (switched) {
          manageMode = false;
          manageSelected = new Set();
          await renderQuickMenu();
        }
      });

      $body.on("click.ptEvent", function (e) {
        if (!p$(e.target).closest(".pt-quick-preset-btn, .pt-quick-preset-dropdown").length) {
          p$(`#${QUICK_MENU_ID} .pt-quick-preset-dropdown`).hide();
        }
      });

      // --- 字号 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-font-minus`, (e) => {
        e.preventDefault();
        e.stopPropagation();
        changeFontSize(-1);
      });

      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-font-plus`, (e) => {
        e.preventDefault();
        e.stopPropagation();
        changeFontSize(1);
      });

      // --- 新建分组 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-create-group-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        createGroup(parentWin().TavernHelper.getLoadedPresetName());
      });

      // --- 管理模式：移入/移出分组 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-assign-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        assignSelectedToGroup(parentWin().TavernHelper.getLoadedPresetName(), Number(p$(this).data("group-index")));
      });

      // --- 管理模式：分组重命名/删除 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-rename-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        renameGroup(parentWin().TavernHelper.getLoadedPresetName(), Number(p$(this).data("group-index")));
      });
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-delete-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        deleteGroup(parentWin().TavernHelper.getLoadedPresetName(), Number(p$(this).data("group-index")));
      });

      // 批量选择后原地刷新选中态（不重渲染，布局不动）
      function refreshManageSelectionUI() {
        const $menu = p$(`#${QUICK_MENU_ID}`);
        $menu.find(".pt-quick-item").each(function () {
          const key = p$(this).data("prompt-key");
          const sel = manageSelected.has(key);
          p$(this).toggleClass("pt-quick-item-manage-selected", sel);
          p$(this).find(".pt-quick-select-btn").toggleClass("active", sel)
            .find("i").attr("class", `fa-solid ${sel ? "fa-square-check" : "fa-square"}`);
        });
        const $hint = $menu.find(".pt-quick-manage-hint");
        $hint.find(".pt-quick-manage-text").text(
          rangeSelectMode
            ? (rangeAnchorKey ? "区间选择：点最后一个条目" : "区间选择：点第一个条目")
            : (manageSelected.size > 0 ? `已选${manageSelected.size}项，点分组「移入」或目标位置移动` : "选中条目后点分组「移入」")
        );
        $hint.find(".pt-quick-manage-cancel").prop("disabled", manageSelected.size === 0);
        const $rangeBtn = $hint.find('.pt-quick-batch-btn[data-batch="range"]');
        $rangeBtn.toggleClass("active", rangeSelectMode)
          .text(rangeSelectMode ? (rangeAnchorKey ? "点终点条目" : "点起点条目") : "区间选择");
      }

      // --- 管理模式：批量选择（全选未分组/反选/区间） ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-batch-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        const kind = p$(this).data("batch");
        if (kind === "ungrouped") {
          lastUngroupedKeys.forEach((k) => manageSelected.add(k));
        } else if (kind === "invert") {
          lastVisibleKeys.forEach((k) => {
            if (manageSelected.has(k)) manageSelected.delete(k); else manageSelected.add(k);
          });
        } else if (kind === "range") {
          rangeSelectMode = !rangeSelectMode;
          rangeAnchorKey = null;
        }
        refreshManageSelectionUI();
      });

      // --- 管理模式：取消选择（原地更新） ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-manage-cancel`, function (e) {
        e.preventDefault();
        e.stopPropagation();
        manageSelected = new Set();
        rangeAnchorKey = null;
        const $menu = p$(`#${QUICK_MENU_ID}`);
        $menu.find(".pt-quick-item-manage-selected").removeClass("pt-quick-item-manage-selected");
        $menu.find(".pt-quick-select-btn.active").removeClass("active").find("i").attr("class", "fa-solid fa-square");
        $menu.find(".pt-quick-manage-text").text("选中条目后点击目标移动");
        p$(this).prop("disabled", true);
      });

      // --- 管理模式：退出 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-manage-exit`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        manageMode = false;
        manageSelected = new Set();
        rangeSelectMode = false;
        rangeAnchorKey = null;
        await renderQuickMenu();
      });

      // --- 管理模式：选中按钮（原地更新 DOM，不重渲染，按钮不增删防误触） ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-select-btn`, function (e) {
        e.preventDefault();
        e.stopPropagation();
        const key = p$(this).data("prompt-key");
        if (rangeSelectMode) {
          if (!rangeAnchorKey) {
            rangeAnchorKey = key;
            manageSelected.add(key);
          } else {
            const i0 = lastVisibleKeys.indexOf(rangeAnchorKey);
            const i1 = lastVisibleKeys.indexOf(key);
            if (i0 !== -1 && i1 !== -1) {
              lastVisibleKeys.slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
                .forEach((k) => manageSelected.add(k));
            } else {
              manageSelected.add(key);
            }
            rangeAnchorKey = null;
            rangeSelectMode = false;
          }
          refreshManageSelectionUI();
          return;
        }
        const nowSelected = !manageSelected.has(key);
        if (nowSelected) manageSelected.add(key); else manageSelected.delete(key);
        refreshManageSelectionUI();
      });

      // --- 管理模式：复制条目 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-copy-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScroll = $content.length ? $content.scrollTop() : 0;

        const key = p$(this).data("prompt-key");
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();

        const result = await duplicatePromptInPreset(loadedName, key);
        if (result) {
          toastr.success("已复制条目");
          if (!uiState.quickMenuState) uiState.quickMenuState = {};
          uiState.quickMenuState[loadedName] = {
            ...(uiState.quickMenuState[loadedName] || {}),
            anchorKey: typeof result === "string" ? result : key,
            scrollTop: savedScroll,
          };
          saveSettings();
          await renderQuickMenu();

          const $newContent = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
          if ($newContent.length) $newContent.scrollTop(savedScroll);
        }
      });

      // --- 管理模式：删除条目 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-delete-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();

        const key = p$(this).data("prompt-key");
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        const prompt = findPromptByKey(activeData, key);

        if (!prompt) {
          toastr.error("未找到该条目");
          return;
        }

        const name = prompt.name || prompt.identifier || "未命名";
        const ok = window.confirm(`确定删除条目「${name}」吗？此操作不可撤销。`);
        if (!ok) return;

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScroll = $content.length ? $content.scrollTop() : 0;

        const success = await deletePromptFromPreset(loadedName, key);
        if (success) {
          toastr.success("已删除条目");
          await renderQuickMenu();

          const $newContent = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
          if ($newContent.length) $newContent.scrollTop(savedScroll);
        }
      });

      // --- 管理模式：点击条目移动 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-item`, async function (e) {
        if (!manageMode) return;
        if (p$(e.target).closest(".pt-quick-copy-btn, .pt-quick-delete-btn, .pt-quick-select-btn, .pt-quick-item-name").length) return;
        if (manageSelected.size === 0) return;

        e.preventDefault();
        e.stopPropagation();

        const targetKey = p$(this).data("prompt-key");
        if (manageSelected.has(targetKey)) return;

        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        const allPrompts = getSelectablePrompts(activeData, true);
        const allKeys = allPrompts.map(p => getPromptKey(p)).filter(Boolean);

        const newOrder = [];
        allKeys.forEach(k => {
          if (manageSelected.has(k)) return;
          newOrder.push(k);
          if (k === targetKey) {
            manageSelected.forEach(sk => {
              if (allKeys.includes(sk)) newOrder.push(sk);
            });
          }
        });

        const success = await reorderPromptsInPreset(loadedName, newOrder);
        if (success) {
          toastr.success(`已移动 ${manageSelected.size} 项`);
          if (navigator.vibrate) navigator.vibrate(50);
        }

        const $contentBeforeMove = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScrollMove = $contentBeforeMove.length ? $contentBeforeMove.scrollTop() : 0;
        manageSelected = new Set();
        invalidateCache();
        await renderQuickMenu();
        const $contentAfterMove = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if ($contentAfterMove.length) $contentAfterMove.scrollTop(savedScrollMove);
      });

      // --- 开关切换 ---
      $body.on("change.ptEvent", `#${QUICK_MENU_ID} .pt-quick-toggle`, async function () {
        const promptKey = p$(this).data("prompt-key"),
          isEnabled = p$(this).is(":checked");
        $body.find(`.pt-quick-toggle[data-prompt-key="${promptKey}"]`).prop("checked", isEnabled);
        const $group = p$(this).closest(".pt-quick-group");
        if ($group.length) updateGroupToggleBtn($group);
        await togglePromptState(promptKey, isEnabled);
      });

      // --- 条目名点击编辑 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-item-name`, function (e) {
        e.stopPropagation();
        const promptKey = p$(this).data("prompt-key"),
          presetName = p$(this).data("preset-name");

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if (!uiState.quickMenuState) uiState.quickMenuState = {};
        uiState.quickMenuState[presetName] = {
          scrollTop: $content.length ? $content.scrollTop() : 0,
          anchorKey: promptKey,
        };
        saveSettings();

        openPromptEditor(promptKey, presetName);
      });

      // --- 分组折叠 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-header`, function (e) {
        if (p$(e.target).closest(".pt-quick-group-toggle-all-btn, .pt-quick-group-assign-btn, .pt-quick-group-rename-btn, .pt-quick-group-delete-btn").length) return;
        const $group = p$(this).closest(".pt-quick-group");
        const presetName = $group.data("preset-name");
        p$(this).toggleClass("collapsed").find(".fa-chevron-down").toggleClass("fa-rotate-270");
        p$(this).next(".pt-quick-group-body").toggleClass("collapsed");
        const groupName = p$(this).find(".pt-quick-group-title span").text().trim();
        const isCollapsed = p$(this).hasClass("collapsed");
        if (groupName && presetName) {
          if (!uiState.groupCollapseState) uiState.groupCollapseState = {};
          if (!uiState.groupCollapseState[presetName]) uiState.groupCollapseState[presetName] = {};
          uiState.groupCollapseState[presetName][groupName] = isCollapsed;
          saveUiState();
          const cached = groupsCache.get(presetName)?.find((g) => g.name === groupName);
          if (cached) cached.collapsed = isCollapsed;
        }
      });

      // --- 分组全选 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-toggle-all-btn`, async function (e) {
        e.stopPropagation();
        const $group = p$(this).closest(".pt-quick-group");
        const $inputs = $group.find(".pt-quick-toggle");
        if (!$inputs.length) return;

        const checkedCount = $inputs.filter(":checked").length;
        const newState = checkedCount === 0;

        $inputs.prop("checked", newState);
        updateGroupToggleBtn($group);

        const keys = [];
        $inputs.each(function () {
          keys.push(p$(this).data("prompt-key"));
        });
        toggleMultiplePrompts(keys, newState);
        toastr.success(newState ? "已全部开启" : "已全部关闭");
      });

      // --- 左滑条目进入管理模式 ---
      (function initQuickMenuSwipe() {
        const SWIPE_THRESHOLD = 60;
        let swipeStartX = 0;
        let swipeStartY = 0;
        let swipeTriggered = false;
        let swipeTarget = null;

        $body.on("touchstart.ptSwipe", `#${QUICK_MENU_ID} .pt-quick-item`, function (e) {
          if (manageMode) return;
          const t = e.originalEvent.touches[0];
          swipeStartX = t.clientX;
          swipeStartY = t.clientY;
          swipeTriggered = false;
          swipeTarget = p$(this);
        });

        $body.on("touchmove.ptSwipe", `#${QUICK_MENU_ID} .pt-quick-item`, function (e) {
          if (manageMode || swipeTriggered || !swipeTarget) return;
          const t = e.originalEvent.touches[0];
          const dx = swipeStartX - t.clientX;
          const dy = Math.abs(t.clientY - swipeStartY);
          if (dx > SWIPE_THRESHOLD && dy < 40) {
            swipeTriggered = true;
            manageMode = true;
            const key = swipeTarget.data("prompt-key");
            if (key) manageSelected.add(key);
            if (navigator.vibrate) navigator.vibrate(30);
            renderQuickMenu();
          }
        });

        $body.on("touchend.ptSwipe", `#${QUICK_MENU_ID} .pt-quick-item`, function () {
          swipeTarget = null;
        });
      })();
    }

    // ========== 初始化 ==========

    async function init() {
      if (isInitialized) return;
      const pDoc = parentWin().document;
      const p$ = parent$();

      loadLegacySettings();
      loadUiState();
      // 迁移放后台，不阻塞轮盘/面板初始化
      setTimeout(() => { migrateLegacySettings(); }, 1200);

      const oldStyle = pDoc.getElementById(STYLE_ID);
      if (oldStyle) oldStyle.remove();

      const styles = `<style id="${STYLE_ID}">
.preset-tagger-quick-overlay, #preset-tagger-quick-menu, #preset-tagger-editor {
  --pt-bg: color-mix(in srgb, var(--SmartThemeBlurTintColor, #202025) 92%, transparent);
  --pt-text-color: var(--SmartThemeBodyColor, #fff);
  --pt-text-color-light: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 60%, transparent);
  --pt-border-color: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 15%, transparent);
  --pt-item-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 5%, transparent);
  --pt-item-hover-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 10%, transparent);
  --pt-item-selected-bg: color-mix(in srgb, var(--SmartThemeHyperLinkColor, #4a69bd) 25%, transparent);
  --pt-accent: var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd));
  --pt-header-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 8%, transparent);
}
.preset-tagger-quick-overlay, .pt-overlay { display:none; position:fixed; top:0; left:0; width:100%; height:100vh; background:rgba(0,0,0,0.5); z-index:10001; align-items:center; justify-content:center; }
#preset-tagger-quick-menu { background:var(--pt-bg); backdrop-filter:blur(16px); border:1px solid var(--pt-border-color); border-radius:12px; z-index:10002; width:360px; max-width:85vw; max-height:80vh; display:flex; flex-direction:column; color:var(--pt-text-color); font-size:14px; }
.pt-quick-topbar { flex-shrink:0; padding:8px 10px; border-bottom:1px solid var(--pt-border-color); display:flex; align-items:center; gap:6px; position:relative; }
.pt-quick-preset-btn { flex:1; display:flex; align-items:center; gap:6px; padding:6px 8px; border-radius:8px; border:1px solid var(--pt-border-color); background:var(--pt-header-bg); color:var(--pt-text-color); cursor:pointer; min-width:0; }
.pt-quick-preset-btn:hover { background:var(--pt-item-hover-bg); border-color:var(--pt-accent); }
.pt-quick-preset-name { flex:1; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-preset-arrow { color:var(--pt-text-color-light); transition:transform 0.2s; flex-shrink:0; }
.pt-quick-preset-dropdown { max-height:40vh; overflow-y:auto; border:1px solid var(--pt-border-color); border-radius:8px; background:var(--pt-bg); backdrop-filter:blur(16px); position:absolute; top:100%; left:0; right:0; z-index:10; margin-top:2px; }
.pt-quick-preset-dropdown-item { padding:10px 12px; cursor:pointer; border-bottom:1px solid var(--pt-border-color); transition:background 0.15s; }
.pt-quick-preset-dropdown-item:hover { background:var(--pt-item-hover-bg); }
.pt-quick-preset-dropdown-item:last-child { border-bottom:none; }
.pt-quick-preset-dropdown-item.pt-current { background:var(--pt-item-selected-bg); font-weight:600; border-left:3px solid var(--pt-accent); }
.pt-quick-topbar-tools { display:flex; gap:4px; flex-shrink:0; }
.pt-quick-manage-hint { flex-shrink:0; padding:6px 10px; min-height:34px; box-sizing:border-box; background:color-mix(in srgb, var(--pt-accent) 22%, var(--pt-bg)); color:var(--pt-text-color); border-bottom:1px solid var(--pt-border-color); font-size:0.85em; display:flex; align-items:center; justify-content:space-between; gap:8px; }
.pt-quick-manage-btns { display:flex; gap:6px; flex-shrink:0; }
.pt-quick-manage-hint { flex-direction:column; align-items:stretch; }
.pt-quick-manage-row { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:26px; }
.pt-quick-batch-row { justify-content:flex-start; }
.pt-quick-batch-btn { flex:1 1 0; min-width:0; padding:5px 6px; border:1px solid var(--pt-border-color); border-radius:6px; background:var(--pt-header-bg); color:var(--pt-text-color); cursor:pointer; font-size:0.82em; white-space:nowrap; }
.pt-quick-batch-btn:hover { background:var(--pt-item-hover-bg); }
.pt-quick-batch-btn.active { background:var(--pt-accent); color:var(--SmartThemeBodyColor); border-color:var(--pt-accent); }
.pt-quick-manage-cancel { padding:2px 10px; border:1px solid var(--pt-border-color); border-radius:4px; background:transparent; color:var(--pt-text-color); cursor:pointer; font-size:0.8em; }
.pt-quick-manage-cancel:disabled { opacity:0.35; cursor:default; }
.pt-quick-manage-cancel:hover:not(:disabled) { background:var(--pt-item-hover-bg); }
.pt-quick-manage-exit { padding:2px 10px; border:1px solid var(--pt-border-color); border-radius:4px; background:transparent; color:var(--pt-text-color); cursor:pointer; font-size:0.8em; }
.pt-quick-manage-exit:hover { background:var(--pt-item-hover-bg); }
.pt-quick-menu-content { padding:15px; overflow-y:auto; flex:1 1 auto; min-height:0; }
.pt-quick-group { margin-bottom:10px; border:1px solid var(--pt-border-color); border-radius:10px; overflow:hidden; background:color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 3%, transparent); }
.pt-quick-group-header { padding:10px 12px; background:var(--pt-header-bg); border-bottom:1px solid var(--pt-border-color); font-weight:600; display:flex; justify-content:space-between; align-items:center; cursor:pointer; }
.pt-quick-group-header.collapsed { border-radius:8px; }
.pt-quick-group-title { display:flex; align-items:center; flex-grow:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-group-actions { display:flex; align-items:center; gap:6px; flex-shrink:0; }
.pt-quick-group-toggle-all-btn { display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:4px; border:1px solid var(--pt-border-color); background:transparent; cursor:pointer; transition:all 0.15s; }
.pt-quick-group-toggle-all-btn:hover { border-color:var(--pt-accent); background:var(--pt-item-hover-bg); }
.pt-quick-group-toggle-all-btn .pt-quick-group-toggle-all { font-size:14px; color:var(--pt-text-color-light); }
.pt-quick-group-toggle-all-btn:hover .pt-quick-group-toggle-all { color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-all-checked { background:var(--pt-accent); border-color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-all-checked .pt-quick-group-toggle-all { color:var(--SmartThemeBodyColor); }
.pt-quick-group-toggle-all-btn.pt-partial-checked { background:color-mix(in srgb, var(--pt-accent) 30%, transparent); border-color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-partial-checked .pt-quick-group-toggle-all { color:var(--pt-accent); }
.pt-quick-group-body { padding:8px; }
.pt-quick-group-body.collapsed { display:none; }
.pt-quick-item { display:flex; align-items:center; justify-content:space-between; padding:8px 10px; margin-bottom:6px; background:var(--pt-item-bg); border-radius:6px; transition:background 0.2s; }
.pt-quick-item:hover { background:var(--pt-item-hover-bg); }
.pt-quick-item:last-child { margin-bottom:0; }
.pt-quick-item-name { flex-grow:1; cursor:pointer; margin-right:10px; transition:color 0.2s; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-item-name:hover { color:var(--pt-accent); }
.pt-quick-group-icon-btn { width:26px; height:26px; flex-shrink:0; border:1px solid var(--pt-border-color); border-radius:4px; background:transparent; color:var(--pt-text-color-light); cursor:pointer; display:inline-flex; align-items:center; justify-content:center; font-size:12px; padding:0; }
.pt-quick-group-icon-btn:hover { color:var(--pt-accent); border-color:var(--pt-accent); }
.pt-quick-group-delete-btn:hover { color:var(--SmartThemeEmColor, var(--pt-accent)); border-color:var(--SmartThemeEmColor, var(--pt-accent)); }
.pt-quick-group-assign-btn { padding:2px 10px; border:1px solid var(--pt-accent); border-radius:4px; background:transparent; color:var(--pt-accent); cursor:pointer; font-size:0.8em; }
.pt-quick-divider { font-size:0.85em; color:var(--pt-text-color-light); margin:12px 0 8px; font-weight:600; text-transform:uppercase; letter-spacing:1px; }
.pt-quick-menu-placeholder { color:var(--pt-text-color-light); text-align:center; padding:20px; display:block; }
.pt-quick-item-manage-selected { background:color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 20%, transparent) !important; color:var(--pt-text-color); }
.pt-quick-item-manage-selected .pt-quick-item-name { color:var(--pt-text-color); font-weight:600; }
.pt-quick-item-manage-selected .pt-builtin-badge { color:var(--pt-text-color-light); }
.pt-quick-copy-btn, .pt-quick-delete-btn, .pt-quick-select-btn { background:none; border:1px solid var(--pt-border-color); color:var(--pt-text-color-light); width:26px; height:26px; border-radius:4px; cursor:pointer; display:flex; align-items:center; justify-content:center; font-size:12px; margin-left:4px; transition:all 0.15s; flex-shrink:0; }
.pt-quick-copy-btn:hover { color:var(--pt-accent); border-color:var(--pt-accent); }
.pt-quick-delete-btn:hover { color:var(--SmartThemeEmColor, var(--pt-accent)); border-color:var(--SmartThemeEmColor, var(--pt-accent)); }
.pt-quick-select-btn.active { background:var(--pt-accent); color:var(--SmartThemeBodyColor); border-color:var(--pt-accent); }
.pt-action-btn { min-width:28px; height:28px; border-radius:4px; border:1px solid var(--pt-border-color); background:transparent; color:var(--pt-text-color-light); cursor:pointer; display:flex; align-items:center; justify-content:center; transition:all 0.2s ease; font-size:13px; padding:0 6px; }
.pt-action-btn:hover { background:var(--pt-item-hover-bg); border-color:var(--pt-accent); color:var(--pt-accent); }
.pt-action-btn.active { background:var(--pt-accent); color:var(--SmartThemeBodyColor); border-color:var(--pt-accent); }
.pt-builtin-badge { color:var(--pt-text-color-light); font-size:11px; margin-right:6px; flex-shrink:0; }
.pt-quick-toggle { width:36px; height:20px; appearance:none; -webkit-appearance:none; background:var(--pt-border-color); border-radius:10px; position:relative; cursor:pointer; transition:background 0.2s; flex-shrink:0; }
.pt-quick-toggle:checked { background:var(--pt-accent); }
.pt-quick-toggle::before { content:''; position:absolute; width:16px; height:16px; border-radius:50%; background:var(--SmartThemeBodyColor); top:2px; left:2px; transition:transform 0.2s; }
.pt-quick-toggle:checked::before { transform:translateX(16px); }
#preset-tagger-editor { z-index:10003; }
.pt-editor-content { background:var(--pt-bg); backdrop-filter:blur(16px); border:1px solid var(--pt-border-color); border-radius:12px; width:500px; max-width:90vw; max-height:85vh; display:flex; flex-direction:column; color:var(--pt-text-color); }
.pt-editor-header { display:flex; justify-content:flex-end; padding:8px 12px; border-bottom:1px solid var(--pt-border-color); }
.pt-editor-close { background:none; border:none; color:var(--pt-text-color-light); font-size:20px; cursor:pointer; width:30px; height:30px; display:flex; align-items:center; justify-content:center; border-radius:6px; }
.pt-editor-close:hover { background:var(--pt-item-hover-bg); color:var(--pt-text-color); }
.pt-editor-body { padding:16px; overflow-y:auto; flex-grow:1; }
.pt-editor-field { margin-bottom:12px; }
.pt-editor-field label { display:block; font-size:0.85em; color:var(--pt-text-color-light); margin-bottom:4px; }
.pt-editor-field input, .pt-editor-field textarea { width:100%; padding:8px 10px; border:1px solid var(--pt-border-color); border-radius:6px; background:var(--pt-item-bg); color:var(--pt-text-color); font-size:inherit; box-sizing:border-box; }
.pt-editor-field input:focus, .pt-editor-field textarea:focus { outline:none; border-color:var(--pt-accent); }
.pt-editor-field-content { flex-grow:1; display:flex; flex-direction:column; }
.pt-editor-textarea { min-height:200px; resize:vertical; font-family:monospace; line-height:1.5; }
.pt-editor-footer { padding:12px 16px; border-top:1px solid var(--pt-border-color); display:flex; justify-content:flex-end; }
.pt-btn-save { padding:8px 24px; background:var(--pt-accent); color:var(--SmartThemeBodyColor); border:none; border-radius:6px; cursor:pointer; font-size:14px; transition:opacity 0.2s; }
.pt-btn-save:hover { opacity:0.85; }
</style>`;

      const $head = p$("head", pDoc);
      $head.append(styles);

      // 创建 Quick Menu DOM
      let $quickOverlay = p$(`.${QUICK_OVER_ID}`);
      if (!$quickOverlay.length) {
        $quickOverlay = p$(`<div class="${QUICK_OVER_ID}" style="display:none;"></div>`);
        const $quickMenu = p$(`<div id="${QUICK_MENU_ID}"></div>`);
        $quickOverlay.append($quickMenu);
        pDoc.body.appendChild($quickOverlay[0]);
      }

      bindEvents();
      log("PresetTagger 初始化完成");
    }

    function openQuickMenu() {
      const p$ = parent$();
      const $overlay = p$(`.${QUICK_OVER_ID}`);
      $overlay.css("display", "flex");
      renderQuickMenu();
    }

    return {
      init,
      openQuickMenu,
      renderQuickMenu,
      invalidateCache,
      getPromptKey,
      findPromptByKey,
      getSelectablePrompts,
      isBuiltinPrompt,
      escapeHtml,
      settings: () => uiState,
      saveSettings,
    };
  })();

  // =========================================================
  // Module 2: Message Range + Hidden floors listing
  // =========================================================
  const MessageRange = (() => {
    const OVERLAY_ID = "msg-range-overlay";

    function showRange(start, end) {
      const ctx = getContext();
      if (!ctx?.chat || !ctx?.addOneMessage) {
        toastr.error("API不可用");
        return;
      }
      const maxIndex = ctx.chat.length - 1;
      if (start < 0 || start > end || end > maxIndex) {
        toastr.error("无效的区间范围");
        return;
      }
      parent$()("#chat").children().remove();
      for (let i = start; i <= end; i++) ctx.addOneMessage(ctx.chat[i], { forceId: i });
      toastr.success(`显示 ${start}-${end} 楼`);
    }

    function resetToDefault() {
      const ctx = getContext();
      if (!ctx?.reloadCurrentChat) {
        toastr.error("API不可用");
        return;
      }
      ctx.reloadCurrentChat();
      toastr.info("已恢复默认显示");
    }

    function formatAsRanges(nums) {
      const arr = (Array.isArray(nums) ? nums : [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n))
        .sort((a, b) => a - b);

      const out = [];
      let s = null;
      let p = null;

      for (const n of arr) {
        if (s === null) {
          s = n;
          p = n;
          continue;
        }
        if (n === p + 1) {
          p = n;
          continue;
        }
        out.push(s === p ? `${s}` : `${s}-${p}`);
        s = n;
        p = n;
      }
      if (s !== null) out.push(s === p ? `${s}` : `${s}-${p}`);
      return out;
    }

    async function collectHiddenFloors() {
      const ctx = getContext();
      if (!Array.isArray(ctx?.chat)) return [];

      const maxIndex = ctx.chat.length - 1;
      if (maxIndex < 0) return [];

      const hidden = [];
      const assistantNoteType = ctx.system_message_types?.ASSISTANT_NOTE;

      for (let i = 0; i < ctx.chat.length; i++) {
        const msg = ctx.chat[i];
        if (!msg || typeof msg !== "object") continue;
        if (msg.is_system !== true) continue;
        if (assistantNoteType && msg.extra?.type === assistantNoteType) continue;
        hidden.push(i);
      }

      return Array.from(new Set(hidden)).sort((a, b) => a - b);
    }

    function ensureResultBox($overlay) {
      const p$ = parent$();
      let $box = $overlay.find(".msg-hidden-result");
      if ($box.length) return $box;

      $box = p$(`
        <div class="msg-hidden-result" style="
          margin-top:10px;
          padding:10px 12px;
          border:1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.15));
          border-radius:8px;
          background: var(--SmartThemeBlurTintColor, rgba(255,255,255,0.05));
          color: var(--SmartThemeBodyColor, inherit);
          font-size: 0.95em;
          line-height: 1.4;
          max-height: 160px;
          overflow: auto;
          white-space: pre-wrap;
          word-break: break-word;
        "></div>
      `);

      const $btnRow = $overlay.find(".msg-range-buttons").last();
      if ($btnRow.length) $btnRow.after($box);
      else $overlay.find(".msg-range-content").append($box);

      return $box;
    }

    async function renderHiddenFloors($overlay) {
      const $box = ensureResultBox($overlay);
      $box.text("正在读取隐藏楼层...");

      const hidden = await collectHiddenFloors();

      const ctx = getContext();
      const total = Array.isArray(ctx?.chat) ? ctx.chat.length : null;

      if (!hidden.length) {
        const suffix = total !== null ? `（共 ${total} 楼）` : "";
        $box.text(`当前没有隐藏楼层${suffix}`);
        return;
      }

      const rangesText = formatAsRanges(hidden).join(", ");
      const header =
        total !== null
          ? `当前隐藏楼层：${hidden.length} 楼 / 总 ${total} 楼`
          : `当前隐藏楼层：${hidden.length} 楼`;

      $box.text(`${header}\n${rangesText}`);
    }

    function openRangeDialog() {
      const p$ = parent$();
      const pDoc = parentWin().document;
      const ctx = getContext();
      if (!ctx?.chat) {
        toastr.error("无法获取聊天数据");
        return;
      }

      let $overlay = p$(`#${OVERLAY_ID}`);
      if (!$overlay.length) {
        $overlay = p$(`<div id="${OVERLAY_ID}"></div>`);
        pDoc.body.appendChild($overlay[0]);
      }

      const maxIndex = ctx.chat.length - 1;
      $overlay
        .html(`
          <div class="msg-range-content" style="
            background: var(--SmartThemeBlurTintColor);
            border: 1px solid var(--SmartThemeBorderColor);
            border-radius: 12px;
            width: 320px;
            max-width: 90vw;
            padding: 20px;
            color: var(--SmartThemeBodyColor);
            backdrop-filter: blur(var(--SmartThemeBlurStrength));
          ">
            <h5 style="margin:0 0 15px; text-align:center; font-weight:500;">
              <i class="fa-solid fa-eye"></i> 显示区间消息
            </h5>
            <p style="margin:0 0 12px; font-size:0.9em; color:var(--SmartThemeBodyColor); opacity:0.8; text-align:center;">
              输入区间范围 (0-${maxIndex})
            </p>
            <input type="text" class="msg-range-input" placeholder="例如: 5-20" autocomplete="off" style="
              width:100%;
              padding:12px;
              border-radius:8px;
              border:1px solid var(--SmartThemeBorderColor);
              background: color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent);
              color: var(--SmartThemeBodyColor);
              font-size:16px;
              text-align:center;
              margin-bottom:15px;
              box-sizing:border-box;
            ">
            <div class="msg-range-buttons" style="display:flex; gap:10px;">
              <button class="msg-range-btn-reset" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid var(--SmartThemeBorderColor); background:color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent); color:var(--SmartThemeBodyColor);">恢复默认</button>
              <button class="msg-range-btn-confirm" type="button" style="flex:1; padding:10px; border-radius:8px; border:none; background:var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor)); color:var(--SmartThemeBodyColor);">确定</button>
            </div>
            <div class="msg-range-buttons" style="display:flex; gap:10px; margin-top:10px;">
              <button class="msg-range-btn-hidden" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid var(--SmartThemeBorderColor); background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor)) 14%, transparent); color:var(--SmartThemeBodyColor);">查看隐藏楼层</button>
            </div>
            <div class="msg-range-info" style="margin-top:12px; font-size:0.85em; opacity:0.8; text-align:center;">
              共 ${ctx.chat.length} 条消息
            </div>
          </div>
        `)
        .css("display", "flex")
        .css("position", "fixed")
        .css("top", "0")
        .css("left", "0")
        .css("width", "100%")
        .css("height", "100vh")
        .css("background", "rgba(0,0,0,0.5)")
        .css("z-index", "10001")
        .css("align-items", "center")
        .css("justify-content", "center");

      const $input = $overlay.find(".msg-range-input");
      setTimeout(() => $input.focus(), 100);

      $overlay.off("click.range").on("click.range", function (e) {
        if (e.target === this) $overlay.hide();
      });

      $overlay
        .find(".msg-range-btn-confirm")
        .off("click")
        .on("click", function () {
          const val = $input.val().trim();
          const match = val.match(/^(\d+)\s*[-~到]\s*(\d+)$/);
          if (!match) {
            toastr.warning("格式错误，请输入如: 5-20");
            return;
          }
          showRange(parseInt(match[1], 10), parseInt(match[2], 10));
          $overlay.hide();
        });

      $overlay
        .find(".msg-range-btn-reset")
        .off("click")
        .on("click", function () {
          resetToDefault();
          $overlay.hide();
        });

      $overlay
        .find(".msg-range-btn-hidden")
        .off("click")
        .on("click", async function () {
          await renderHiddenFloors($overlay);
        });

      $input.off("keydown").on("keydown", function (e) {
        if (e.key === "Enter") $overlay.find(".msg-range-btn-confirm").click();
        if (e.key === "Escape") $overlay.hide();
      });
    }

    return { openRangeDialog, resetToDefault };
  })();

  // =========================================================
  // Module 3: Radial Menu (long-press)
  // =========================================================
  const RadialMenu = (() => {
    const LONG_PRESS_DURATION = 400;
    const MOVE_THRESHOLD = 10;
    const SWIPE_THRESHOLD = 60;
    const MENU_CONTAINER_ID = "radial-menu-container";
    const BUTTON_CLASS = "radial-menu-button";
    const SELECTED_CLASS = "selected";
    const MENU_RADIUS = 90;

    const BUTTONS_CONFIG = [
      { id: "showMessageRange", angle: 0, icon: "fa-eye" },
      { id: "toggleFullscreen", angle: 45, icon: "fa-expand" },
      { id: "scrollToTop", angle: 90, icon: "fa-arrow-up" },
      { id: "deleteMessage", angle: 135, icon: "fa-trash-can" },
      { id: "editOrConfirm", angle: 180, icon: "fa-pencil" },
      { id: "openPresetQuickMenu", angle: 225, icon: "fa-list" },
      { id: "scrollToBottom", angle: 270, icon: "fa-arrow-down" },
      { id: "openPresetSettings", angle: 315, icon: "fa-tags" },
    ];

    let touchTimer = null;
    let menuVisible = false;
    let selectedButton = null;
    let longPressedCard = null;
    let isPossiblyLongPress = false;
    let pressCoords = { x: 0, y: 0 };
    let animationFrameId = null;
    let fingerCoords = { x: 0, y: 0 };
    let buttonDataCache = [];
    let isEditingMode = false;
    let editingMesElement = null;
    let isBound = false;

    const mapValue = (v, fl, fh, tl, th) => tl + ((th - tl) * (Math.max(fl, Math.min(v, fh)) - fl)) / (fh - fl);

    function injectMenuStyles() {
      const pDoc = parentWin().document;
      const p$ = parent$();
      const STYLE_ID = "radial-menu-styles";
      p$(`#${STYLE_ID}`, pDoc).remove();
      const styles = `<style id="${STYLE_ID}">
#${MENU_CONTAINER_ID}{position:fixed;top:0;left:0;width:100%;height:100%;z-index:9999;pointer-events:none;display:none}
.${BUTTON_CLASS}{position:absolute;width:44px;height:44px;background:color-mix(in srgb, var(--SmartThemeBlurTintColor) 88%, transparent);backdrop-filter:blur(var(--SmartThemeBlurStrength, 8px));color:var(--SmartThemeBodyColor);border:1.5px solid var(--SmartThemeBorderColor);border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:20px;pointer-events:auto;transition:transform .15s cubic-bezier(.25,.1,.25,1),background .15s,border-color .15s;transform:translate(-50%,-50%);box-shadow:0 4px 15px rgba(0,0,0,0.35)}
.${BUTTON_CLASS}.${SELECTED_CLASS}{background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor)) 45%, var(--SmartThemeBlurTintColor));border-color:var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor));color:var(--SmartThemeBodyColor)}
.${BUTTON_CLASS}[data-id='deleteMessage'].${SELECTED_CLASS}{background:color-mix(in srgb, var(--SmartThemeEmColor, var(--SmartThemeQuoteColor)) 55%, var(--SmartThemeBlurTintColor));border-color:var(--SmartThemeEmColor, var(--SmartThemeQuoteColor))}
</style>`;
      p$(pDoc.head).append(styles);
    }

    function createMenuUI() {
      const pDoc = parentWin().document;
      const p$ = parent$();
      p$(`#${MENU_CONTAINER_ID}`, pDoc).remove();
      const $container = p$("<div/>", { id: MENU_CONTAINER_ID });
      BUTTONS_CONFIG.forEach((cfg) => {
        $container.append(p$("<div/>", { class: BUTTON_CLASS, "data-id": cfg.id }).html(`<i class="fa-solid ${cfg.icon}"></i>`));
      });
      $container.appendTo(p$("body", pDoc));
    }

    function toggleFullscreen() {
      const doc = parentWin().document;
      const el = doc.documentElement;
      const isFs = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (isFs) (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
      else (el.requestFullscreen || el.webkitRequestFullscreen).call(el, { navigationUI: "hide" });
    }

    function findTopMessage($s) {
      let t = null;
      let min = Infinity;
      $s.find(".mes:visible").each(function () {
        const r = this.getBoundingClientRect();
        const cr = $s[0].getBoundingClientRect();
        if (r.bottom > cr.top && r.top < cr.bottom && r.top < min) {
          min = r.top;
          t = this;
        }
      });
      return t;
    }

    function findBottomMessage($s) {
      let b = null;
      let max = -Infinity;
      $s.find(".mes:visible").each(function () {
        const r = this.getBoundingClientRect();
        const cr = $s[0].getBoundingClientRect();
        if (r.bottom > cr.top && r.top < cr.bottom && r.bottom > max) {
          max = r.bottom;
          b = this;
        }
      });
      return b;
    }

    function scrollToTop() {
      const $s = parent$()(EXT.selectors.chat);
      if (!$s.length) return;
      const t = findTopMessage($s);
      if (!t) return;
      if (Math.abs(t.getBoundingClientRect().top - $s[0].getBoundingClientRect().top) < 5) {
        const $p = parent$()(t).prev(".mes");
        if ($p.length) $p[0].scrollIntoView({ behavior: "smooth", block: "start" });
        else toastr.info("已是首条");
      } else t.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function scrollToBottom() {
      const $s = parent$()(EXT.selectors.chat);
      if (!$s.length) return;
      const b = findBottomMessage($s);
      if (!b) return;
      if (Math.abs(b.getBoundingClientRect().bottom - $s[0].getBoundingClientRect().bottom) < 5) {
        const $n = parent$()(b).next(".mes");
        if ($n.length) $n[0].scrollIntoView({ behavior: "smooth", block: "end" });
        else toastr.info("已是末条");
      } else b.scrollIntoView({ behavior: "smooth", block: "end" });
    }

    function deleteMessage() {
      if (!longPressedCard) return;
      const $m = parent$()(longPressedCard);
      const $e = $m.find(EXT.selectors.messageEditBtn);
      const $d = $m.find(EXT.selectors.messageDeleteBtn);
      if ($e.length && $d.length) {
        $e.trigger("click");
        $d.trigger("click");
      } else toastr.error("删除失败");
    }

    // ===== 编辑定位：scrollTop setter 守卫 =====
    // 思路（借鉴柏宝箱的定位技巧，自己实现）：编辑进/出时 ST 会程序化写
    // #chat.scrollTop（focus scrollIntoView 跳顶、退出滚到底），事后纠正压不住。
    // 改为在 Element.prototype 的 scrollTop setter 上装守卫：守卫窗口内拦截
    // #chat 上偏离锚点的程序化写入直接吞掉；用户 wheel/触摸滑动立即放行并解除。
    // 守卫只在窗口内生效，结束恢复原 descriptor，不影响其他扩展。
    const scrollGuard = {
      installed: false,
      active: false,
      chat: null,
      anchor: 0,
      tolerance: 2,
      originalDesc: null,
      originalScrollIntoView: null,
      timer: null,
      observer: null,
      cleanupFns: [],

      install(w) {
        if (this.installed) return true;
        const proto = w.Element?.prototype;
        if (!proto) return false;
        const desc = Object.getOwnPropertyDescriptor(proto, "scrollTop");
        if (!desc || typeof desc.set !== "function" || typeof desc.get !== "function") return false;
        this.originalDesc = desc;
        const guard = this;
        try {
          Object.defineProperty(proto, "scrollTop", {
            configurable: true,
            enumerable: desc.enumerable,
            get() { return desc.get.call(this); },
            set(v) {
              if (guard.active && this === guard.chat
                  && Math.abs(Number(v) - guard.anchor) > guard.tolerance) {
                return; // 吞掉偏离锚点的程序化写入
              }
              desc.set.call(this, v);
            },
          });
        } catch (e) { return false; }
        // focus 的 scrollIntoView 走浏览器内部滚动、不经 setter，一并拦截
        if (typeof proto.scrollIntoView === "function") {
          this.originalScrollIntoView = proto.scrollIntoView;
          const orig = this.originalScrollIntoView;
          proto.scrollIntoView = function (...args) {
            if (guard.active && guard.chat && guard.chat.contains(this)) return;
            return orig.apply(this, args);
          };
        }
        this.installed = true;
        return true;
      },

      uninstall(w) {
        if (!this.installed) return;
        const proto = w.Element?.prototype;
        try {
          if (proto && this.originalDesc) Object.defineProperty(proto, "scrollTop", this.originalDesc);
          if (proto && this.originalScrollIntoView) proto.scrollIntoView = this.originalScrollIntoView;
        } catch (e) {}
        this.installed = false;
        this.originalDesc = null;
        this.originalScrollIntoView = null;
      },

      // 开启守卫窗口：锚点为当前 scrollTop，duration 后自动解除并卸载
      arm(w, chat, duration = 2000) {
        this.disarm(w);
        if (!this.install(w)) return false;
        this.chat = chat;
        this.anchor = chat.scrollTop;
        this.active = true;

        const release = () => this.disarm(w);
        let touchY = null;
        const onWheel = () => release();
        const onTouchStart = (ev) => { touchY = ev.touches?.[0]?.clientY ?? null; };
        const onTouchMove = (ev) => {
          const y = ev.touches?.[0]?.clientY;
          if (touchY !== null && y !== undefined && Math.abs(y - touchY) > 12) release();
        };
        chat.addEventListener("wheel", onWheel, true);
        chat.addEventListener("touchstart", onTouchStart, true);
        chat.addEventListener("touchmove", onTouchMove, true);
        this.cleanupFns.push(() => {
          chat.removeEventListener("wheel", onWheel, true);
          chat.removeEventListener("touchstart", onTouchStart, true);
          chat.removeEventListener("touchmove", onTouchMove, true);
        });

        // 浏览器内部滚动（focus 等）绕过 setter 时，靠 observer/定时把位置拉回锚点
        const restore = () => {
          if (!this.active) return;
          if (Math.abs(chat.scrollTop - this.anchor) > this.tolerance) {
            this.originalDesc.set.call(chat, this.anchor);
          }
        };
        this.restore = restore;
        if (typeof w.MutationObserver === "function") {
          this.observer = new w.MutationObserver(restore);
          this.observer.observe(chat, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
        }
        const onFocusIn = () => { restore(); setTimeout(restore, 50); setTimeout(restore, 150); };
        chat.addEventListener("focusin", onFocusIn, true);
        this.cleanupFns.push(() => chat.removeEventListener("focusin", onFocusIn, true));
        [0, 50, 120, 250, 450, 800, 1200, 1600].forEach((ms) => setTimeout(restore, ms));
        w.requestAnimationFrame?.(() => { restore(); w.requestAnimationFrame?.(restore); });

        this.timer = setTimeout(release, duration);
        return true;
      },

      disarm(w) {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (this.observer) { this.observer.disconnect(); this.observer = null; }
        this.cleanupFns.forEach((fn) => { try { fn(); } catch (e) {} });
        this.cleanupFns = [];
        this.active = false;
        this.chat = null;
        this.uninstall(w);
      },
    };

    // 编辑进/出：先开守卫锁住当前 scrollTop，再触发 ST 的编辑切换
    function preserveScrollAround(el, action) {
      const w = parentWin();
      const chat = w.document.querySelector(EXT.selectors.chat);
      if (!chat || !el) { action(); return; }
      scrollGuard.arm(w, chat, 2000);
      action();
      // 动作后立刻拉回一次，覆盖同步滚动
      scrollGuard.restore?.();
    }

    function editOrConfirm() {
      if (!longPressedCard) return;
      const card = longPressedCard;
      const $m = parent$()(card);
      const $e = $m.find(EXT.selectors.messageEditBtn);
      if ($e.length && $e.is(":visible")) preserveScrollAround(card, () => $e.trigger("click"));
      else {
        const $d = $m.find(EXT.selectors.messageDoneBtn);
        if ($d.length) preserveScrollAround(card, () => $d.trigger("click"));
        else toastr.error("操作失败");
      }
    }

    function isMessageEditing($mes) {
      return $mes.find(EXT.selectors.messageDoneBtn).length > 0 && $mes.find(EXT.selectors.messageDoneBtn).is(":visible");
    }

    function saveMessageEdit($mes) {
      const $doneBtn = $mes.find(EXT.selectors.messageDoneBtn);
      if ($doneBtn.length && $doneBtn.is(":visible")) {
        preserveScrollAround($mes[0], () => $doneBtn.trigger("click"));
        toastr.success("已保存编辑");
        return true;
      }
      return false;
    }

    function updateScales() {
      let sel = null;
      for (const b of buttonDataCache) {
        const dx = b.center.x - fingerCoords.x;
        const dy = b.center.y - fingerCoords.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const scale = mapValue(dist, 22, 180, 1.2, 0.55);
        b.element.style.transform = `translate(-50%, -50%) scale(${scale})`;
        if (dist < b.radius + 5) {
          b.element.classList.add(SELECTED_CLASS);
          sel = b.element;
        } else b.element.classList.remove(SELECTED_CLASS);
      }
      selectedButton = sel;
      animationFrameId = null;
    }

    function onTouchMove(e) {
      const t = e.originalEvent.touches[0];

      if (isEditingMode && editingMesElement) {
        const deltaX = t.clientX - pressCoords.x;
        const deltaY = Math.abs(t.clientY - pressCoords.y);
        if (deltaX > SWIPE_THRESHOLD && deltaY < 50) {
          saveMessageEdit(parent$()(editingMesElement));
          isEditingMode = false;
          editingMesElement = null;
          isPossiblyLongPress = false;
          if (touchTimer) clearTimeout(touchTimer);
          return;
        }
      }

      if (!menuVisible) {
        if (isPossiblyLongPress) {
          const d = Math.sqrt((t.clientX - pressCoords.x) ** 2 + (t.clientY - pressCoords.y) ** 2);
          if (d > MOVE_THRESHOLD) {
            isPossiblyLongPress = false;
            if (touchTimer) clearTimeout(touchTimer);
          }
        }
        return;
      }

      e.preventDefault();
      fingerCoords = { x: t.clientX, y: t.clientY };
      if (!animationFrameId) animationFrameId = parentWin().requestAnimationFrame(updateScales);
    }

    function onTouchStart(e) {
      if (touchTimer) clearTimeout(touchTimer);
      const t = e.originalEvent.touches[0];
      pressCoords = { x: t.clientX, y: t.clientY };
      longPressedCard = e.currentTarget;
      isPossiblyLongPress = true;

      const $mes = parent$()(e.currentTarget);
      if (isMessageEditing($mes)) {
        isEditingMode = true;
        editingMesElement = e.currentTarget;
        return;
      }
      isEditingMode = false;
      editingMesElement = null;

      touchTimer = setTimeout(() => {
        if (!isPossiblyLongPress) return;

        menuVisible = true;
        const $c = parent$()(`#${MENU_CONTAINER_ID}`);
        buttonDataCache = [];

        $c.find(`.${BUTTON_CLASS}`).each(function () {
          const id = parent$()(this).data("id");
          const cfg = BUTTONS_CONFIG.find((c) => c.id === id);
          if (!cfg) return;

          const r = MENU_RADIUS;
          const a = (cfg.angle * Math.PI) / 180;
          const fL = pressCoords.x + r * Math.cos(a);
          const fT = pressCoords.y - r * Math.sin(a);

          parent$()(this).css({ left: `${fL}px`, top: `${fT}px` });
          buttonDataCache.push({ element: this, center: { x: fL, y: fT }, radius: 22 });
        });

        $c.show();
      }, LONG_PRESS_DURATION);
    }

    function onTouchEnd() {
      if (animationFrameId) {
        parentWin().cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      if (touchTimer) clearTimeout(touchTimer);
      isPossiblyLongPress = false;

      if (isEditingMode) {
        isEditingMode = false;
        editingMesElement = null;
        return;
      }

      if (menuVisible) {
        if (selectedButton) {
          const id = parent$()(selectedButton).data("id");
          try {
            switch (id) {
              case "scrollToTop":
                scrollToTop();
                break;
              case "scrollToBottom":
                scrollToBottom();
                break;
              case "deleteMessage":
                deleteMessage();
                break;
              case "editOrConfirm":
                editOrConfirm();
                break;
              case "showMessageRange":
                MessageRange.openRangeDialog();
                break;
              case "toggleFullscreen":
                toggleFullscreen();
                break;
              case "openPresetQuickMenu":
                PresetTagger.openQuickMenu();
                break;
              case "openPresetSettings":
                // reserved
                break;
            }
          } catch (err) {
            console.error(`${EXT.logPrefix} RadialMenu error:`, err);
            toastr.error("操作出错");
          }
        }

        parent$()(`#${MENU_CONTAINER_ID}`).hide();
        parent$()(`.${BUTTON_CLASS}`).removeClass(SELECTED_CLASS).css("transform", "translate(-50%, -50%) scale(1)");
        menuVisible = false;
        selectedButton = null;
        longPressedCard = null;
      }
    }

    function bindChatEventsWithRetry(retryLeft = 25) {
      const p$ = parent$();
      const $chat = p$(EXT.selectors.chat, parentWin().document);
      if (!$chat.length) {
        if (retryLeft > 0) return setTimeout(() => bindChatEventsWithRetry(retryLeft - 1), 300);
        console.warn(`${EXT.logPrefix} #chat not found, bind failed`);
        return;
      }

      $chat.off(".radialMenu");
      $chat.on("touchstart.radialMenu", EXT.selectors.message, onTouchStart);
      $chat.on("touchmove.radialMenu", EXT.selectors.message, onTouchMove);
      $chat.on("touchend.radialMenu touchcancel.radialMenu", EXT.selectors.message, onTouchEnd);

      isBound = true;
      log("径向菜单事件绑定完成");
    }

    async function init() {
      injectMenuStyles();
      createMenuUI();
      setTimeout(() => PresetTagger.init(), 800);
      bindChatEventsWithRetry();
    }

    return { init, bindChatEventsWithRetry };
  })();

  // =========================================================
  // Extension entry
  // =========================================================
  async function initExtension() {
    log("初始化扩展 (SillyTavern 1.15)");
    try {
      await RadialMenu.init();
    } catch (e) {
      console.error(`${EXT.logPrefix} init failed:`, e);
    }
  }

  // Delay slightly to let ST UI boot.
  setTimeout(initExtension, 500);
})();
