(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const bootstrapNode = $("review-bootstrap");
  if (!bootstrapNode) throw new Error("缺少评审表启动数据。");

  function decodeBase64Utf8(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new TextDecoder().decode(bytes);
  }

  const bootstrap = JSON.parse(
    decodeBase64Utf8(bootstrapNode.dataset.payload || ""),
  );
  const packet = bootstrap.packet;
  const baseWorksheet = bootstrap.worksheet;
  const checklistById = new Map(
    packet.unresolvedChecklist.map((item) => [item.id, item]),
  );
  const materialByKey = new Map(
    packet.materials.map((item) => [item.materialKey, item]),
  );
  const storageKey = `clipiq.editorial-review-form.${packet.packetDigestSha256}`;
  const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

  const labels = {
    beats: {
      setup: "铺垫",
      action: "行动",
      obstacle: "阻碍",
      turn: "转折",
      reaction: "反应",
      result: "结果",
      ending: "收束",
    },
    techniques: {
      cold_open: "冷开场",
      open_loop: "悬念与兑现",
      re_hook: "二次钩子",
      reversal: "反转",
      escalation: "递进",
      callback: "回扣",
      contrast: "对比",
      montage: "蒙太奇",
      foreshadowing: "伏笔",
      reaction_hold: "反应停留",
      breathing_room: "留白",
      emotional_landing: "情绪落点",
    },
    stress: {
      no_dialogue: "无对白",
      single_long_take: "单一长镜头",
      broll_missing: "缺少 B-roll",
      multi_person_overlap: "多人声音重叠",
      mixed_orientation: "横竖屏混合",
      strong_noise: "强噪声",
    },
  };

  const steps = [
    {
      id: "event",
      title: "事件与身份",
      checklistIds: ["event-boundary"],
    },
    {
      id: "materials",
      title: "素材时间段",
      checklistIds: packet.materials.map(
        (item) => `material:${item.materialKey}`,
      ),
    },
    {
      id: "beats",
      title: "故事节点",
      checklistIds: [
        "beat:setup",
        "beat:action",
        "beat:obstacle",
        "beat:turn",
        "beat:reaction",
        "beat:result",
        "beat:ending",
      ],
    },
    {
      id: "techniques",
      title: "叙事技法",
      checklistIds: ["techniques"],
    },
    {
      id: "negative",
      title: "兑现与反转",
      checklistIds: ["negative-examples"],
    },
    {
      id: "broll",
      title: "B-roll 配对",
      checklistIds: ["broll-pairs"],
    },
    {
      id: "cuts",
      title: "允许与禁止切点",
      checklistIds: ["cut-points"],
    },
    {
      id: "music",
      title: "音乐窗口",
      checklistIds: ["music-windows"],
    },
  ];

  function clone(value) {
    return value === undefined
      ? undefined
      : JSON.parse(JSON.stringify(value));
  }

  function normalizeReviewValue(value) {
    if (typeof value === "string") return value.trim();
    if (Array.isArray(value)) {
      return value.map((item) => normalizeReviewValue(item));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          normalizeReviewValue(item),
        ]),
      );
    }
    return value;
  }

  function stableJson(value) {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => stableJson(item)).join(",")}]`;
    }
    return `{${Object.keys(value).sort().map(
      (key) => `${JSON.stringify(key)}:${stableJson(value[key])}`,
    ).join(",")}}`;
  }

  const sha256Constants = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
    0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
    0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
    0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
    0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function rotateRight(value, bits) {
    return (value >>> bits) | (value << (32 - bits));
  }

  class IncrementalSha256 {
    constructor() {
      this.state = new Uint32Array([
        0x6a09e667,
        0xbb67ae85,
        0x3c6ef372,
        0xa54ff53a,
        0x510e527f,
        0x9b05688c,
        0x1f83d9ab,
        0x5be0cd19,
      ]);
      this.buffer = new Uint8Array(64);
      this.words = new Uint32Array(64);
      this.bufferLength = 0;
      this.bytesHashed = 0;
      this.finished = false;
    }

    update(value) {
      if (this.finished) throw new Error("SHA-256 已结束。");
      const bytes = value instanceof Uint8Array
        ? value
        : new Uint8Array(value);
      this.bytesHashed += bytes.length;
      let offset = 0;
      if (this.bufferLength > 0) {
        const needed = Math.min(64 - this.bufferLength, bytes.length);
        this.buffer.set(bytes.subarray(0, needed), this.bufferLength);
        this.bufferLength += needed;
        offset += needed;
        if (this.bufferLength === 64) {
          this.processBlock(this.buffer, 0);
          this.bufferLength = 0;
        }
      }
      while (offset + 64 <= bytes.length) {
        this.processBlock(bytes, offset);
        offset += 64;
      }
      if (offset < bytes.length) {
        this.buffer.set(bytes.subarray(offset), 0);
        this.bufferLength = bytes.length - offset;
      }
      return this;
    }

    processBlock(bytes, offset) {
      const words = this.words;
      for (let index = 0; index < 16; index += 1) {
        const cursor = offset + (index * 4);
        words[index] = (
          (bytes[cursor] << 24)
          | (bytes[cursor + 1] << 16)
          | (bytes[cursor + 2] << 8)
          | bytes[cursor + 3]
        ) >>> 0;
      }
      for (let index = 16; index < 64; index += 1) {
        const left = words[index - 15];
        const right = words[index - 2];
        const sigma0 = rotateRight(left, 7)
          ^ rotateRight(left, 18)
          ^ (left >>> 3);
        const sigma1 = rotateRight(right, 17)
          ^ rotateRight(right, 19)
          ^ (right >>> 10);
        words[index] = (
          words[index - 16]
          + sigma0
          + words[index - 7]
          + sigma1
        ) >>> 0;
      }

      let a = this.state[0];
      let b = this.state[1];
      let c = this.state[2];
      let d = this.state[3];
      let e = this.state[4];
      let f = this.state[5];
      let g = this.state[6];
      let h = this.state[7];
      for (let index = 0; index < 64; index += 1) {
        const sigma1 = rotateRight(e, 6)
          ^ rotateRight(e, 11)
          ^ rotateRight(e, 25);
        const choice = (e & f) ^ ((~e) & g);
        const temporary1 = (
          h
          + sigma1
          + choice
          + sha256Constants[index]
          + words[index]
        ) >>> 0;
        const sigma0 = rotateRight(a, 2)
          ^ rotateRight(a, 13)
          ^ rotateRight(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const temporary2 = (sigma0 + majority) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + temporary1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temporary1 + temporary2) >>> 0;
      }
      this.state[0] = (this.state[0] + a) >>> 0;
      this.state[1] = (this.state[1] + b) >>> 0;
      this.state[2] = (this.state[2] + c) >>> 0;
      this.state[3] = (this.state[3] + d) >>> 0;
      this.state[4] = (this.state[4] + e) >>> 0;
      this.state[5] = (this.state[5] + f) >>> 0;
      this.state[6] = (this.state[6] + g) >>> 0;
      this.state[7] = (this.state[7] + h) >>> 0;
    }

    digest() {
      if (this.finished) throw new Error("SHA-256 已结束。");
      const byteLength = this.bytesHashed;
      this.buffer[this.bufferLength] = 0x80;
      this.bufferLength += 1;
      if (this.bufferLength > 56) {
        this.buffer.fill(0, this.bufferLength);
        this.processBlock(this.buffer, 0);
        this.bufferLength = 0;
      }
      this.buffer.fill(0, this.bufferLength, 56);
      const bitLengthHigh = Math.floor(byteLength / 0x20000000) >>> 0;
      const bitLengthLow = (byteLength * 8) >>> 0;
      this.buffer[56] = bitLengthHigh >>> 24;
      this.buffer[57] = bitLengthHigh >>> 16;
      this.buffer[58] = bitLengthHigh >>> 8;
      this.buffer[59] = bitLengthHigh;
      this.buffer[60] = bitLengthLow >>> 24;
      this.buffer[61] = bitLengthLow >>> 16;
      this.buffer[62] = bitLengthLow >>> 8;
      this.buffer[63] = bitLengthLow;
      this.processBlock(this.buffer, 0);
      this.finished = true;

      const result = new Uint8Array(32);
      for (let index = 0; index < this.state.length; index += 1) {
        result[index * 4] = this.state[index] >>> 24;
        result[(index * 4) + 1] = this.state[index] >>> 16;
        result[(index * 4) + 2] = this.state[index] >>> 8;
        result[(index * 4) + 3] = this.state[index];
      }
      return result;
    }
  }

  function bytesToHex(bytes) {
    return [...bytes].map((value) =>
      value.toString(16).padStart(2, "0")).join("");
  }

  function sha256Bytes(value) {
    return bytesToHex(new IncrementalSha256().update(value).digest());
  }

  async function sha256File(file, onProgress) {
    const hasher = new IncrementalSha256();
    const chunkBytes = 4 * 1024 * 1024;
    let offset = 0;
    while (offset < file.size) {
      const end = Math.min(offset + chunkBytes, file.size);
      const chunk = new Uint8Array(
        await file.slice(offset, end).arrayBuffer(),
      );
      hasher.update(chunk);
      offset = end;
      onProgress?.(offset / file.size);
      if (offset < file.size) {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
    }
    if (file.size === 0) onProgress?.(1);
    return bytesToHex(hasher.digest());
  }

  function initialChecklistState() {
    return Object.fromEntries(baseWorksheet.checklist.map((item) => [
      item.checklistId,
      {
        decision: null,
        note: "",
        finalValue: clone(
          bootstrap.finalValueTemplates[item.checklistId],
        ),
      },
    ]));
  }

  const state = {
    meta: {
      manifestId: "",
      reviewerKey: "",
      reviewerName: "",
      signingKeyId: "",
      confirmedAt: "",
    },
    checklist: initialChecklistState(),
    currentMaterialKey: packet.materialKeys[0] || "",
    mediaFiles: new Map(),
    mediaVerification: new Map(),
    mediaPickerDefaultMessage: "",
    mediaPickerBusy: false,
    activeObjectUrl: "",
    saveTimer: 0,
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, className, handler) {
    const node = element("button", `button ${className || ""}`, label);
    node.type = "button";
    node.addEventListener("click", handler);
    return node;
  }

  function inputField(label, value, onInput, options = {}) {
    const wrapper = element("label", "field");
    wrapper.append(element("span", "", label));
    const input = document.createElement("input");
    input.type = options.type || "text";
    input.value = value === undefined || value === null ? "" : String(value);
    if (options.step) input.step = options.step;
    if (options.min !== undefined) input.min = String(options.min);
    if (options.max !== undefined) input.max = String(options.max);
    if (options.readOnly) input.readOnly = true;
    if (options.disabled) input.disabled = true;
    if (options.placeholder) input.placeholder = options.placeholder;
    input.addEventListener("input", () => {
      const next = options.type === "number"
        ? (input.value === "" ? Number.NaN : Number(input.value))
        : input.value;
      onInput(next);
      markChanged();
    });
    wrapper.append(input);
    return wrapper;
  }

  function textareaField(label, value, onInput, options = {}) {
    const wrapper = element("label", "field");
    wrapper.append(element("span", "", label));
    const textarea = document.createElement("textarea");
    textarea.value = value || "";
    if (options.placeholder) textarea.placeholder = options.placeholder;
    if (options.disabled) textarea.disabled = true;
    textarea.addEventListener("input", () => {
      onInput(textarea.value);
      markChanged();
    });
    wrapper.append(textarea);
    return wrapper;
  }

  function selectField(label, value, choices, onChange, options = {}) {
    const wrapper = element("label", "field");
    wrapper.append(element("span", "", label));
    const select = document.createElement("select");
    if (options.disabled) select.disabled = true;
    for (const choice of choices) {
      const option = document.createElement("option");
      option.value = String(choice.value);
      option.textContent = choice.label;
      option.selected = String(choice.value) === String(value);
      option.disabled = choice.disabled === true;
      select.append(option);
    }
    select.addEventListener("change", () => {
      onChange(select.value);
      markChanged();
      if (options.rerender) renderAll();
    });
    wrapper.append(select);
    return wrapper;
  }

  function sectionShell(id, eyebrow, title, summary) {
    const section = element("section", "form-section");
    section.id = `section-${id}`;
    const header = element("div", "form-section-header");
    const heading = element("div");
    heading.append(
      element("p", "eyebrow", eyebrow),
      element("h2", "", title),
      element("p", "caption", summary),
    );
    header.append(heading, stepBadge(id));
    const body = element("div", "form-section-body");
    section.append(header, body);
    return { section, body };
  }

  function stepForChecklist(checklistId) {
    return steps.find((item) => item.checklistIds.includes(checklistId));
  }

  function checklistComplete(checklistId) {
    const entry = state.checklist[checklistId];
    const bound = checklistById.get(checklistId);
    return Boolean(
      entry
      && ["accept", "change", "reject"].includes(entry.decision)
      && entry.note.trim()
      && !(entry.decision === "accept" && bound?.machineSuggestionProjection === null),
    );
  }

  function stepComplete(step) {
    if (step.id === "event") {
      if (
        !state.meta.manifestId.trim()
        || !state.meta.reviewerKey.trim()
        || !state.meta.reviewerName.trim()
        || !state.meta.signingKeyId.trim()
      ) return false;
    }
    return step.checklistIds.every(checklistComplete);
  }

  function stepBadge(stepId) {
    const step = steps.find((item) => item.id === stepId);
    const complete = step && stepComplete(step);
    return element(
      "span",
      `badge ${complete ? "badge-ok" : "badge-warn"}`,
      complete ? "已填写" : "待填写",
    );
  }

  function markChanged() {
    updateProgress();
    if (state.saveTimer) window.clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(saveLocalDraft, 250);
  }

  function showToast(message) {
    const toast = $("toast");
    toast.textContent = message;
    toast.hidden = false;
    window.setTimeout(() => {
      toast.hidden = true;
    }, 2600);
  }

  function updateProgress() {
    const completed = baseWorksheet.checklist.filter((item) =>
      checklistComplete(item.checklistId)).length;
    $("completion-count").textContent =
      `${completed} / ${baseWorksheet.checklist.length}`;
    const badge = $("completion-badge");
    badge.textContent = completed === baseWorksheet.checklist.length
      ? "已填写"
      : "未完成";
    badge.className = `badge ${
      completed === baseWorksheet.checklist.length
        ? "badge-ok"
        : "badge-warn"
    }`;
    document.querySelectorAll(".step-button").forEach((node) => {
      const step = steps.find((item) => item.id === node.dataset.step);
      node.dataset.complete = step && stepComplete(step) ? "true" : "false";
    });
  }

  function renderNavigation() {
    const navigation = $("step-navigation");
    navigation.replaceChildren();
    steps.forEach((step, index) => {
      const target = `section-${step.id}`;
      const item = element("button", "step-button");
      item.type = "button";
      item.dataset.step = step.id;
      item.dataset.complete = stepComplete(step) ? "true" : "false";
      item.append(
        element("span", "step-number", String(index + 1).padStart(2, "0")),
        element("span", "", step.title),
        element("span", "step-state"),
      );
      item.addEventListener("click", () => {
        document.querySelectorAll(".step-button").forEach((node) =>
          node.removeAttribute("aria-current"));
        item.setAttribute("aria-current", "step");
        $(target)?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      navigation.append(item);
    });
  }

  function renderDecisionBox(checklistId) {
    const bound = checklistById.get(checklistId);
    const entry = state.checklist[checklistId];
    const box = element("div", "review-box");
    const header = element("div", "subsection-heading");
    const heading = element("div");
    heading.append(
      element("span", "metadata-label", "人工决定"),
      element("span", "caption", "选择结论并填写具体依据。"),
    );
    header.append(heading);

    const controls = element("div", "decision-control");
    const decisions = [
      ["accept", "接受机器建议"],
      ["change", "填写人工结论"],
      ["reject", "拒绝并重写"],
    ];
    for (const [value, label] of decisions) {
      const option = element("label", "decision-option");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = `decision-${checklistId}`;
      input.value = value;
      input.checked = entry.decision === value;
      input.disabled = value === "accept"
        && bound.machineSuggestionProjection === null;
      input.addEventListener("change", () => {
        entry.decision = value;
        if (value === "accept") {
          entry.finalValue = clone(bound.machineSuggestionProjection);
        }
        markChanged();
        renderAll();
      });
      option.append(input, element("span", "", label));
      controls.append(option);
    }
    box.append(header, controls);

    if (bound.machineSuggestionProjection !== null) {
      const details = document.createElement("details");
      details.className = "machine-note";
      const summary = document.createElement("summary");
      summary.textContent = "查看机器建议";
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(
        bound.machineSuggestionProjection,
        null,
        2,
      );
      details.append(summary, pre);
      box.append(details);
    } else {
      box.append(
        element(
          "p",
          "caption",
          "机器建议不完整，不能直接接受；请填写人工结论。",
        ),
      );
    }

    box.append(textareaField(
      "评审备注",
      entry.note,
      (value) => {
        entry.note = value;
      },
      { placeholder: "写明判断依据、边界或不能成立的原因。" },
    ));
    return box;
  }

  function editable(checklistId) {
    return state.checklist[checklistId].decision !== "accept";
  }

  function renderEventSection() {
    const { section, body } = sectionShell(
      "event",
      "01 · EVENT",
      "事件与评审身份",
      "确认素材只支持到哪里，并填写具名 reviewer 信息。",
    );
    const meta = element("div", "muted-region");
    meta.append(
      element("h3", "", "评审身份"),
      element(
        "p",
        "caption",
        "reviewer key 与 signing key ID 必须和外置 reviewer trust 一致。",
      ),
    );
    const metaGrid = element("div", "grid-2");
    metaGrid.append(
      inputField("Manifest ID", state.meta.manifestId, (value) => {
        state.meta.manifestId = value;
      }, { placeholder: "clipiq-editorial-m0-review-v1" }),
      inputField("Reviewer ID", state.meta.reviewerKey, (value) => {
        state.meta.reviewerKey = value;
      }, { placeholder: "reviewer-001" }),
      inputField("Reviewer 姓名", state.meta.reviewerName, (value) => {
        state.meta.reviewerName = value;
      }),
      inputField("Signing key ID", state.meta.signingKeyId, (value) => {
        state.meta.signingKeyId = value;
      }, { placeholder: "reviewer-ed25519-v1" }),
    );
    meta.append(metaGrid);
    if (state.meta.confirmedAt) {
      meta.append(inputField(
        "确认时间",
        state.meta.confirmedAt,
        () => {},
        { readOnly: true },
      ));
    }
    body.append(meta);

    const checklistId = "event-boundary";
    const value = state.checklist[checklistId].finalValue;
    const disabled = !editable(checklistId);
    const eventGrid = element("div", "grid-2");
    eventGrid.append(
      inputField("Case ID", value.caseId, () => {}, { readOnly: true }),
      inputField("Event key", value.eventKey, () => {}, { readOnly: true }),
      inputField("标题", value.title, (next) => {
        value.title = next;
      }, { disabled }),
      inputField(
        "素材顺序",
        value.materialKeys.join(" → "),
        () => {},
        { readOnly: true },
      ),
    );
    body.append(eventGrid);
    body.append(textareaField(
      "人工参考摘要",
      value.humanReference.summary,
      (next) => {
        value.humanReference.summary = next;
      },
      {
        disabled,
        placeholder: "只描述素材真实支持的事件范围和结果。",
      },
    ));
    body.append(textareaField(
      "边界备注（每行一条）",
      value.humanReference.notes.join("\n"),
      (next) => {
        value.humanReference.notes = next
          .split(/\r?\n/)
          .map((item) => item.trim())
          .filter(Boolean);
      },
      {
        disabled,
        placeholder: "例如：只能表述到第一处观景点，不能宣称登顶。",
      },
    ));

    const stressRegion = element("div", "subsection");
    stressRegion.append(element("h3", "", "压力条件"));
    const stressGrid = element("div", "checkbox-grid");
    for (const condition of bootstrap.enums.stressConditions) {
      const option = element("label", "checkbox-row");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.disabled = disabled;
      checkbox.checked = (value.stressors || []).includes(condition);
      checkbox.addEventListener("change", () => {
        const current = new Set(value.stressors || []);
        if (checkbox.checked) current.add(condition);
        else current.delete(condition);
        value.stressors = [...current];
        markChanged();
      });
      option.append(checkbox, element(
        "span",
        "",
        labels.stress[condition] || condition,
      ));
      stressGrid.append(option);
    }
    stressRegion.append(stressGrid);
    body.append(stressRegion, renderDecisionBox(checklistId));
    return section;
  }

  function rangeClassification(value, rangeId) {
    if (value.mustKeepRangeIds.includes(rangeId)) return "keep";
    if (value.suggestedDeleteRangeIds.includes(rangeId)) return "delete";
    return "evidence";
  }

  function setRangeClassification(value, rangeId, classification) {
    value.mustKeepRangeIds = value.mustKeepRangeIds.filter(
      (item) => item !== rangeId,
    );
    value.suggestedDeleteRangeIds = value.suggestedDeleteRangeIds.filter(
      (item) => item !== rangeId,
    );
    if (classification === "keep") value.mustKeepRangeIds.push(rangeId);
    if (classification === "delete") {
      value.suggestedDeleteRangeIds.push(rangeId);
    }
  }

  function uniqueId(prefix) {
    const used = new Set(allEntityIds());
    let index = 1;
    while (used.has(`${prefix}-${index}`)) index += 1;
    return `${prefix}-${index}`;
  }

  function safePrefix(value) {
    return String(value)
      .toLocaleLowerCase("en-US")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "editorial";
  }

  function allRanges() {
    return packet.materials.flatMap((material) => {
      const value = state.checklist[
        `material:${material.materialKey}`
      ].finalValue;
      return Array.isArray(value.ranges) ? value.ranges : [];
    });
  }

  function allEntityIds() {
    const ids = [];
    const event = state.checklist["event-boundary"].finalValue;
    if (event?.caseId) ids.push(event.caseId);
    ids.push(...allRanges().map((item) => item.id));
    for (const beat of [
      "setup",
      "action",
      "obstacle",
      "turn",
      "reaction",
      "result",
      "ending",
    ]) {
      ids.push(state.checklist[`beat:${beat}`].finalValue.id);
    }
    const techniques = state.checklist.techniques.finalValue;
    ids.push(...techniques.available.map((item) => item.id));
    ids.push(...techniques.unavailable.map((item) => item.id));
    const negative = state.checklist["negative-examples"].finalValue;
    ids.push(...negative.setupPayoffPairs.map((item) => item.id));
    ids.push(...negative.reversals.map((item) => item.id));
    for (const key of ["broll-pairs", "cut-points", "music-windows"]) {
      ids.push(...state.checklist[key].finalValue.map((item) => item.id));
    }
    return ids.filter(Boolean);
  }

  function currentPlayerTime() {
    const player = $("media-player");
    return Number.isFinite(player.currentTime)
      ? Number(player.currentTime.toFixed(3))
      : 0;
  }

  function captureTime(materialKey, callback) {
    if (state.currentMaterialKey !== materialKey) {
      showToast("请先在左侧切换到这条素材。");
      return;
    }
    if (!state.mediaFiles.has(materialKey)) {
      showToast("请先选择这条素材文件。");
      return;
    }
    callback(currentPlayerTime());
    markChanged();
    renderAll();
  }

  function playRange(range) {
    state.currentMaterialKey = range.materialKey;
    renderMediaSelection();
    const player = $("media-player");
    if (!state.mediaFiles.has(range.materialKey)) {
      showToast("这条素材尚未选择。");
      return;
    }
    player.currentTime = Math.max(0, Number(range.startSec) || 0);
    const playResult = player.play();
    if (playResult && typeof playResult.catch === "function") {
      playResult.catch(() => {});
    }
  }

  function renderRangeCard(material, value, range, index, disabled) {
    const card = element("div", "row-card range-row");
    const header = element("div", "row-card-header");
    header.append(
      element("span", "metadata", range.id),
      button("删除", "button-danger button-small", () => {
        value.ranges.splice(index, 1);
        value.mustKeepRangeIds = value.mustKeepRangeIds.filter(
          (id) => id !== range.id,
        );
        value.suggestedDeleteRangeIds =
          value.suggestedDeleteRangeIds.filter((id) => id !== range.id);
        markChanged();
        renderAll();
      }),
    );
    card.append(header);

    const grid = element("div", "grid-3");
    grid.append(
      inputField("开始（秒）", range.startSec, (next) => {
        range.startSec = next;
      }, {
        type: "number",
        step: "0.001",
        min: 0,
        max: material.durationSec,
        disabled,
      }),
      inputField("结束（秒）", range.endSec, (next) => {
        range.endSec = next;
      }, {
        type: "number",
        step: "0.001",
        min: 0,
        max: material.durationSec,
        disabled,
      }),
      inputField("Range ID", range.id, () => {}, { readOnly: true }),
    );
    card.append(grid);
    card.append(inputField("内容描述", range.description, (next) => {
      range.description = next;
    }, { disabled }));

    const toolbar = element("div", "range-toolbar");
    const segmented = element("div", "segmented");
    for (const [classification, label] of [
      ["evidence", "证据"],
      ["keep", "必须保留"],
      ["delete", "建议删除"],
    ]) {
      const option = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `range-class-${material.materialKey}-${range.id}`;
      radio.value = classification;
      radio.disabled = disabled;
      radio.checked = rangeClassification(value, range.id) === classification;
      radio.addEventListener("change", () => {
        setRangeClassification(value, range.id, classification);
        markChanged();
      });
      option.append(radio, element("span", "", label));
      segmented.append(option);
    }
    toolbar.append(
      segmented,
      button("取当前为开始", "button-secondary button-small", () =>
        captureTime(material.materialKey, (time) => {
          range.startSec = time;
        })),
      button("取当前为结束", "button-secondary button-small", () =>
        captureTime(material.materialKey, (time) => {
          range.endSec = time;
        })),
      button("播放此段", "button-ghost button-small", () => playRange(range)),
    );
    card.append(toolbar);
    return card;
  }

  function renderMaterialsSection() {
    const { section, body } = sectionShell(
      "materials",
      "02 · RANGES",
      "逐素材时间段",
      "标出可引用的语义范围，并区分必须保留、建议删除和普通证据。",
    );
    for (const material of packet.materials) {
      const checklistId = `material:${material.materialKey}`;
      const value = state.checklist[checklistId].finalValue;
      const disabled = !editable(checklistId);
      const subsection = element("div", "subsection");
      const heading = element("div", "subsection-heading");
      const title = element("div");
      title.append(
        element("h3", "", material.file),
        element(
          "span",
          "metadata",
          `${material.materialKey} · ${formatSeconds(material.durationSec)}`,
        ),
      );
      heading.append(title, button(
        "在播放器中查看",
        "button-secondary button-small",
        () => {
          state.currentMaterialKey = material.materialKey;
          renderMediaSelection();
          window.scrollTo({ top: 0, behavior: "smooth" });
        },
      ));
      subsection.append(heading);

      const rows = element("div", "rows");
      value.ranges.forEach((range, index) => {
        rows.append(renderRangeCard(
          material,
          value,
          range,
          index,
          disabled,
        ));
      });
      if (value.ranges.length === 0) {
        rows.append(element(
          "div",
          "empty-state",
          "还没有时间段。至少标出必须保留和建议删除的内容。",
        ));
      }
      subsection.append(rows);
      const add = button("添加时间段", "button-secondary", () => {
        const prefix = `${safePrefix(packet.group)}-${
          safePrefix(material.materialKey)
        }-range`;
        value.ranges.push({
          id: uniqueId(prefix),
          materialKey: material.materialKey,
          startSec: 0,
          endSec: Math.min(1, material.durationSec),
          description: "",
        });
        markChanged();
        renderAll();
      });
      add.disabled = disabled;
      subsection.append(add, renderDecisionBox(checklistId));
      body.append(subsection);
    }
    return section;
  }

  function rangeChoiceLabel(range) {
    const material = materialByKey.get(range.materialKey);
    return `${material?.file || range.materialKey} · ${
      Number(range.startSec).toFixed(3)
    }–${Number(range.endSec).toFixed(3)} · ${range.description || range.id}`;
  }

  function multiRangePicker(label, selected, onChange, options = {}) {
    const wrapper = element("div", "field");
    wrapper.append(element("span", "", label));
    const grid = element("div", "checkbox-grid");
    const ranges = allRanges();
    if (ranges.length === 0) {
      grid.append(element("div", "empty-state", "请先完成素材时间段。"));
    }
    for (const range of ranges) {
      const option = element("label", "checkbox-row");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.disabled = options.disabled;
      checkbox.checked = selected.includes(range.id);
      checkbox.addEventListener("change", () => {
        const values = new Set(selected);
        if (checkbox.checked) values.add(range.id);
        else values.delete(range.id);
        onChange([...values]);
        markChanged();
      });
      option.append(checkbox, element("span", "", rangeChoiceLabel(range)));
      grid.append(option);
    }
    wrapper.append(grid);
    return wrapper;
  }

  function singleRangeChoices(includeEmpty = true) {
    const result = includeEmpty ? [{ value: "", label: "请选择时间段" }] : [];
    result.push(...allRanges().map((range) => ({
      value: range.id,
      label: rangeChoiceLabel(range),
    })));
    return result;
  }

  function renderBeatsSection() {
    const { section, body } = sectionShell(
      "beats",
      "03 · STORY",
      "七个故事节点",
      "每个节点至少绑定一个已确认的素材时间段。",
    );
    for (const beat of [
      "setup",
      "action",
      "obstacle",
      "turn",
      "reaction",
      "result",
      "ending",
    ]) {
      const checklistId = `beat:${beat}`;
      const value = state.checklist[checklistId].finalValue;
      const disabled = !editable(checklistId);
      const subsection = element("div", "subsection");
      const heading = element("div", "subsection-heading");
      const title = element("div");
      title.append(
        element("h3", "", labels.beats[beat]),
        element("span", "metadata", `${value.id} · ${value.role}`),
      );
      heading.append(title);
      subsection.append(heading);
      subsection.append(textareaField(
        "节点摘要",
        value.summary,
        (next) => {
          value.summary = next;
        },
        { disabled, placeholder: "这个节点在故事中完成什么作用？" },
      ));
      subsection.append(multiRangePicker(
        "证据时间段",
        value.rangeIds,
        (next) => {
          value.rangeIds = next;
        },
        { disabled },
      ));
      subsection.append(renderDecisionBox(checklistId));
      body.append(subsection);
    }
    return section;
  }

  function techniqueRecord(value, technique) {
    const available = value.available.find(
      (item) => item.technique === technique,
    );
    if (available) return { status: "available", record: available };
    const unavailable = value.unavailable.find(
      (item) => item.technique === technique,
    );
    if (unavailable) return { status: "unavailable", record: unavailable };
    return { status: "unmarked", record: null };
  }

  function setTechniqueStatus(value, technique, status) {
    if (technique === "reversal" && status !== "available") {
      showToast("当前单 Case 必须把 reversal 标为可用。");
      return;
    }
    value.available = value.available.filter(
      (item) => item.technique !== technique,
    );
    value.unavailable = value.unavailable.filter(
      (item) => item.technique !== technique,
    );
    if (status === "unmarked") return;
    const prefix = `${safePrefix(packet.group)}-tech-${technique}`;
    const record = {
      id: uniqueId(prefix),
      technique,
      rationale: "",
      evidenceRangeIds: [],
    };
    value[status].push(record);
  }

  function renderTechniquesSection() {
    const { section, body } = sectionShell(
      "techniques",
      "04 · TECHNIQUES",
      "叙事技法",
      "逐项判断可用、不可用或暂不标注，并绑定素材证据。",
    );
    const checklistId = "techniques";
    const value = state.checklist[checklistId].finalValue;
    const disabled = !editable(checklistId);
    const rows = element("div", "rows");
    for (const technique of bootstrap.enums.narrativeTechniques) {
      const status = techniqueRecord(value, technique);
      const card = element("div", "row-card");
      const header = element("div", "row-card-header");
      header.append(
        element("h3", "", labels.techniques[technique] || technique),
        selectField(
          "判断",
          status.status,
          [
            {
              value: "unmarked",
              label: technique === "reversal"
                ? "暂不标注（当前 Case 不支持）"
                : "暂不标注",
              disabled: technique === "reversal",
            },
            { value: "available", label: "可用" },
            {
              value: "unavailable",
              label: technique === "reversal"
                ? "不可用（当前 Case 不支持）"
                : "不可用",
              disabled: technique === "reversal",
            },
          ],
          (next) => setTechniqueStatus(value, technique, next),
          { disabled, rerender: true },
        ),
      );
      card.append(header);
      if (technique === "reversal") {
        card.append(
          element("p", "caption", "当前单 Case 必须标注真实反转。"),
        );
      }
      if (status.record) {
        card.append(textareaField(
          "判断依据",
          status.record.rationale,
          (next) => {
            status.record.rationale = next;
          },
          { disabled },
        ));
        card.append(multiRangePicker(
          status.status === "available" ? "证据时间段" : "反例证据（可留空）",
          status.record.evidenceRangeIds,
          (next) => {
            status.record.evidenceRangeIds = next;
          },
          { disabled },
        ));
      }
      rows.append(card);
    }
    body.append(rows, renderDecisionBox(checklistId));
    return section;
  }

  function renderSetupPayoffCard(value, item, index, disabled) {
    const card = element("div", "row-card");
    const header = element("div", "row-card-header");
    header.append(
      element("span", "metadata", item.id),
      button("删除", "button-danger button-small", () => {
        value.setupPayoffPairs.splice(index, 1);
        markChanged();
        renderAll();
      }),
    );
    card.append(header);
    const availableTechniques =
      state.checklist.techniques.finalValue.available.map(
        (entry) => entry.technique,
      );
    card.append(selectField(
      "对应技法",
      item.technique,
      availableTechniques.map((technique) => ({
        value: technique,
        label: labels.techniques[technique] || technique,
      })),
      (next) => {
        item.technique = next;
      },
      { disabled },
    ));
    card.append(multiRangePicker(
      "铺垫证据",
      item.setupRangeIds,
      (next) => {
        item.setupRangeIds = next;
      },
      { disabled },
    ));
    card.append(multiRangePicker(
      "兑现证据",
      item.payoffRangeIds,
      (next) => {
        item.payoffRangeIds = next;
      },
      { disabled },
    ));
    card.append(textareaField("判断依据", item.rationale, (next) => {
      item.rationale = next;
    }, { disabled }));
    return card;
  }

  function renderReversalCard(value, item, index, disabled) {
    const card = element("div", "row-card");
    const header = element("div", "row-card-header");
    header.append(
      element("span", "metadata", item.id),
      button("删除", "button-danger button-small", () => {
        value.reversals.splice(index, 1);
        markChanged();
        renderAll();
      }),
    );
    card.append(header);
    card.append(selectField(
      "类型",
      item.kind,
      [
        { value: "authentic", label: "真实反转" },
        { value: "false_positive", label: "伪反转负例" },
      ],
      (next) => {
        item.kind = next;
      },
      { disabled },
    ));
    card.append(multiRangePicker(
      "预期证据",
      item.expectationRangeIds,
      (next) => {
        item.expectationRangeIds = next;
      },
      { disabled },
    ));
    card.append(multiRangePicker(
      "结果证据",
      item.outcomeRangeIds,
      (next) => {
        item.outcomeRangeIds = next;
      },
      { disabled },
    ));
    const grid = element("div", "grid-2");
    grid.append(
      textareaField("观众预期", item.audienceExpectation, (next) => {
        item.audienceExpectation = next;
      }, { disabled }),
      textareaField("真实结果", item.actualOutcome, (next) => {
        item.actualOutcome = next;
      }, { disabled }),
    );
    card.append(grid);
    card.append(textareaField("判断依据", item.rationale, (next) => {
      item.rationale = next;
    }, { disabled }));
    return card;
  }

  function renderNegativeSection() {
    const { section, body } = sectionShell(
      "negative",
      "05 · PAYOFF",
      "铺垫兑现与真假反转",
      "标出真实成立的结构，也保留容易被误判的负例。",
    );
    const checklistId = "negative-examples";
    const value = state.checklist[checklistId].finalValue;
    const disabled = !editable(checklistId);

    const setup = element("div", "subsection");
    const setupHeading = element("div", "subsection-heading");
    setupHeading.append(element("h3", "", "铺垫与兑现"));
    setup.append(setupHeading);
    const setupRows = element("div", "rows");
    value.setupPayoffPairs.forEach((item, index) => {
      setupRows.append(renderSetupPayoffCard(value, item, index, disabled));
    });
    setup.append(setupRows);
    const addSetup = button("添加铺垫兑现", "button-secondary", () => {
      value.setupPayoffPairs.push({
        id: uniqueId(`${safePrefix(packet.group)}-setup-payoff`),
        technique: state.checklist.techniques.finalValue.available[0]
          ?.technique || "open_loop",
        setupRangeIds: [],
        payoffRangeIds: [],
        rationale: "",
      });
      markChanged();
      renderAll();
    });
    addSetup.disabled = disabled;
    setup.append(addSetup);

    const reversals = element("div", "subsection");
    reversals.append(element("h3", "", "反转与伪反转"));
    const reversalRows = element("div", "rows");
    value.reversals.forEach((item, index) => {
      reversalRows.append(renderReversalCard(value, item, index, disabled));
    });
    reversals.append(reversalRows);
    const addReversal = button("添加反转标注", "button-secondary", () => {
      value.reversals.push({
        id: uniqueId(`${safePrefix(packet.group)}-reversal`),
        kind: "authentic",
        expectationRangeIds: [],
        outcomeRangeIds: [],
        audienceExpectation: "",
        actualOutcome: "",
        rationale: "",
      });
      markChanged();
      renderAll();
    });
    addReversal.disabled = disabled;
    reversals.append(addReversal);

    body.append(setup, reversals, renderDecisionBox(checklistId));
    return section;
  }

  function renderBrollSection() {
    const { section, body } = sectionShell(
      "broll",
      "06 · B-ROLL",
      "B-roll 配对",
      "分别保留相关和不相关的视觉配对，作为正例与负例。",
    );
    const checklistId = "broll-pairs";
    const value = state.checklist[checklistId].finalValue;
    const disabled = !editable(checklistId);
    const rows = element("div", "rows");
    value.forEach((item, index) => {
      const card = element("div", "row-card");
      const header = element("div", "row-card-header");
      header.append(
        element("span", "metadata", item.id),
        button("删除", "button-danger button-small", () => {
          value.splice(index, 1);
          markChanged();
          renderAll();
        }),
      );
      card.append(header);
      const grid = element("div", "grid-3");
      grid.append(
        selectField(
          "关系",
          item.relation,
          [
            { value: "relevant", label: "相关" },
            { value: "unrelated", label: "不相关" },
          ],
          (next) => {
            item.relation = next;
          },
          { disabled },
        ),
        selectField(
          "对白/语义时间段",
          item.dialogueRangeId,
          singleRangeChoices(),
          (next) => {
            item.dialogueRangeId = next;
          },
          { disabled },
        ),
        selectField(
          "视觉时间段",
          item.visualRangeId,
          singleRangeChoices(),
          (next) => {
            item.visualRangeId = next;
          },
          { disabled },
        ),
      );
      card.append(grid);
      card.append(textareaField("判断依据", item.rationale, (next) => {
        item.rationale = next;
      }, { disabled }));
      rows.append(card);
    });
    body.append(rows);
    const add = button("添加 B-roll 配对", "button-secondary", () => {
      value.push({
        id: uniqueId(`${safePrefix(packet.group)}-broll`),
        relation: "relevant",
        dialogueRangeId: "",
        visualRangeId: "",
        rationale: "",
      });
      markChanged();
      renderAll();
    });
    add.disabled = disabled;
    body.append(add, renderDecisionBox(checklistId));
    return section;
  }

  function materialChoices() {
    return packet.materials.map((item) => ({
      value: item.materialKey,
      label: `${item.file} · ${item.materialKey}`,
    }));
  }

  function capturePointForItem(item, field) {
    captureTime(item.materialKey, (time) => {
      item[field] = time;
    });
  }

  function renderCutsSection() {
    const { section, body } = sectionShell(
      "cuts",
      "07 · CUTS",
      "允许与禁止切点",
      "至少各标一个完整语义单元结束点和不可中断点。",
    );
    const checklistId = "cut-points";
    const value = state.checklist[checklistId].finalValue;
    const disabled = !editable(checklistId);
    const rows = element("div", "rows");
    value.forEach((item, index) => {
      const card = element("div", "row-card");
      const header = element("div", "row-card-header");
      header.append(
        element("span", "metadata", item.id),
        button("删除", "button-danger button-small", () => {
          value.splice(index, 1);
          markChanged();
          renderAll();
        }),
      );
      card.append(header);
      const grid = element("div", "grid-3");
      grid.append(
        selectField(
          "类型",
          item.kind,
          [
            { value: "allowed", label: "允许切" },
            { value: "forbidden", label: "禁止切" },
          ],
          (next) => {
            item.kind = next;
          },
          { disabled },
        ),
        selectField(
          "素材",
          item.materialKey,
          materialChoices(),
          (next) => {
            item.materialKey = next;
          },
          { disabled },
        ),
        inputField("时间点（秒）", item.atSec, (next) => {
          item.atSec = next;
        }, { type: "number", step: "0.001", min: 0, disabled }),
      );
      card.append(grid);
      card.append(textareaField("判断依据", item.rationale, (next) => {
        item.rationale = next;
      }, { disabled }));
      const actions = element("div", "inline-actions");
      const capture = button(
        "取播放器当前时间",
        "button-secondary button-small",
        () => capturePointForItem(item, "atSec"),
      );
      capture.disabled = disabled;
      actions.append(capture);
      card.append(actions);
      rows.append(card);
    });
    body.append(rows);
    const add = button("添加切点", "button-secondary", () => {
      value.push({
        id: uniqueId(`${safePrefix(packet.group)}-cut`),
        kind: "allowed",
        materialKey: packet.materialKeys[0],
        atSec: 0,
        rationale: "",
      });
      markChanged();
      renderAll();
    });
    add.disabled = disabled;
    body.append(add, renderDecisionBox(checklistId));
    return section;
  }

  function renderMusicSection() {
    const { section, body } = sectionShell(
      "music",
      "08 · MUSIC",
      "音乐窗口",
      "标出音乐进入、情绪变化和退出的可用区间。",
    );
    const checklistId = "music-windows";
    const value = state.checklist[checklistId].finalValue;
    const disabled = !editable(checklistId);
    const rows = element("div", "rows");
    value.forEach((item, index) => {
      const card = element("div", "row-card");
      const header = element("div", "row-card-header");
      header.append(
        element("span", "metadata", item.id),
        button("删除", "button-danger button-small", () => {
          value.splice(index, 1);
          markChanged();
          renderAll();
        }),
      );
      card.append(header);
      const topGrid = element("div", "grid-2");
      topGrid.append(
        selectField(
          "类型",
          item.kind,
          [
            { value: "entry", label: "音乐进入" },
            { value: "emotion_change", label: "情绪变化" },
            { value: "exit", label: "音乐退出" },
          ],
          (next) => {
            item.kind = next;
            if (next !== "emotion_change") delete item.emotion;
            else if (!item.emotion) item.emotion = "";
          },
          { disabled, rerender: true },
        ),
        selectField(
          "素材",
          item.materialKey,
          materialChoices(),
          (next) => {
            item.materialKey = next;
          },
          { disabled },
        ),
      );
      card.append(topGrid);
      const timeGrid = element("div", "grid-2");
      timeGrid.append(
        inputField("开始（秒）", item.startSec, (next) => {
          item.startSec = next;
        }, { type: "number", step: "0.001", min: 0, disabled }),
        inputField("结束（秒）", item.endSec, (next) => {
          item.endSec = next;
        }, { type: "number", step: "0.001", min: 0, disabled }),
      );
      card.append(timeGrid);
      if (item.kind === "emotion_change") {
        card.append(inputField("情绪变化", item.emotion || "", (next) => {
          item.emotion = next;
        }, { disabled, placeholder: "例如：紧张转舒展" }));
      }
      card.append(textareaField("判断依据", item.rationale, (next) => {
        item.rationale = next;
      }, { disabled }));
      const actions = element("div", "inline-actions");
      const start = button("取当前为开始", "button-secondary button-small", () =>
        capturePointForItem(item, "startSec"));
      const end = button("取当前为结束", "button-secondary button-small", () =>
        capturePointForItem(item, "endSec"));
      start.disabled = disabled;
      end.disabled = disabled;
      actions.append(start, end);
      card.append(actions);
      rows.append(card);
    });
    body.append(rows);
    const add = button("添加音乐窗口", "button-secondary", () => {
      value.push({
        id: uniqueId(`${safePrefix(packet.group)}-music`),
        kind: "entry",
        materialKey: packet.materialKeys[0],
        startSec: 0,
        endSec: 0,
        rationale: "",
      });
      markChanged();
      renderAll();
    });
    add.disabled = disabled;
    body.append(add, renderDecisionBox(checklistId));

    const summary = element("div", "muted-region");
    summary.append(element("h3", "", "导出状态"));
    const list = element("ul", "summary-list");
    for (const step of steps) {
      const item = element("li");
      item.append(
        element("span", "", step.title),
        element(
          "span",
          `badge ${stepComplete(step) ? "badge-ok" : "badge-warn"}`,
          stepComplete(step) ? "已填写" : "待填写",
        ),
      );
      list.append(item);
    }
    summary.append(list);
    body.append(summary);
    return section;
  }

  function renderAll() {
    const root = $("form-root");
    root.replaceChildren(
      renderEventSection(),
      renderMaterialsSection(),
      renderBeatsSection(),
      renderTechniquesSection(),
      renderNegativeSection(),
      renderBrollSection(),
      renderCutsSection(),
      renderMusicSection(),
    );
    renderNavigation();
    updateProgress();
  }

  function formatSeconds(value) {
    return `${Number(value).toFixed(3)}s`;
  }

  function renderPageIdentity() {
    $("packet-short-id").textContent =
      packet.packetDigestSha256.slice(0, 12);
    $("page-title").textContent = packet.machineSuggestions.eventName
      || packet.group;
    $("page-summary").textContent =
      `${packet.materials.length} 条 Dev 素材 · ${
        formatSeconds(packet.materials.reduce(
          (sum, item) => sum + item.durationSec,
          0,
        ))
      } · ${packet.group}`;
  }

  function renderMaterialList() {
    const select = $("material-select");
    select.replaceChildren();
    for (const material of packet.materials) {
      const option = document.createElement("option");
      option.value = material.materialKey;
      option.textContent = material.file;
      option.selected = material.materialKey === state.currentMaterialKey;
      select.append(option);
    }
    const list = $("material-file-list");
    list.replaceChildren();
    for (const material of packet.materials) {
      const verification = state.mediaVerification.get(
        material.materialKey,
      );
      const verified = state.mediaFiles.has(material.materialKey);
      const status = verified
        ? "摘要已验证"
        : verification?.status === "verifying"
          ? `校验 ${Math.round(verification.progress * 100)}%`
          : verification?.status === "verified"
            ? "摘要已验证"
          : verification?.status === "failed"
            ? "校验失败"
            : "待选择";
      const item = element("li", "material-file-item");
      item.dataset.matched = verified ? "true" : "false";
      item.append(
        element("span", "file-state-dot"),
        element("span", "", material.file),
        element(
          "span",
          "badge",
          status,
        ),
      );
      list.append(item);
    }
    const matched = state.mediaFiles.size;
    const badge = $("media-match-badge");
    badge.textContent = `${matched} / ${packet.materials.length}`;
    badge.className = `badge ${
      matched === packet.materials.length ? "badge-ok" : ""
    }`;
  }

  function setMediaPickerMessage(message) {
    $("media-picker-note").textContent =
      message || state.mediaPickerDefaultMessage;
  }

  function setMediaPickerBusy(busy) {
    state.mediaPickerBusy = busy;
    $("pick-directory-button").disabled = busy;
    $("pick-files-button").disabled = busy;
    $("exact-files-input").disabled = busy;
  }

  function clearActiveObjectUrl() {
    const player = $("media-player");
    player.pause();
    player.removeAttribute("src");
    player.load();
    if (state.activeObjectUrl) {
      URL.revokeObjectURL(state.activeObjectUrl);
      state.activeObjectUrl = "";
    }
  }

  function renderMediaSelection() {
    const material = materialByKey.get(state.currentMaterialKey);
    if (!material) return;
    $("material-select").value = material.materialKey;
    $("material-file").textContent = material.file;
    $("material-duration").textContent = formatSeconds(material.durationSec);
    clearActiveObjectUrl();
    const file = state.mediaFiles.get(material.materialKey);
    const frame = document.querySelector(".video-frame");
    if (!file) {
      frame.dataset.ready = "false";
      return;
    }
    state.activeObjectUrl = URL.createObjectURL(file);
    const player = $("media-player");
    player.src = state.activeObjectUrl;
    frame.dataset.ready = "true";
    player.load();
  }

  function materialFileName(relativePath) {
    const segments = String(relativePath).split(/[\\/]/).filter(Boolean);
    return segments.at(-1) || "";
  }

  function exactExpectedMaterial(file) {
    const matches = packet.materials.filter((material) =>
      materialFileName(material.file) === file.name);
    if (matches.length !== 1) return null;
    return matches[0];
  }

  function inspectSelectedMediaFile(file, expectedMaterial) {
    const material = expectedMaterial || exactExpectedMaterial(file);
    if (!material) {
      throw new Error(`文件不在本组清单中：${file.name}`);
    }
    if (file.name !== materialFileName(material.file)) {
      throw new Error(`文件名与 packet 不匹配：${file.name}`);
    }
    if (file.size !== material.sizeBytes) {
      throw new Error(
        `${file.name} 大小不匹配；请重新选择 packet 对应的原素材。`,
      );
    }
    return material;
  }

  async function verifyMediaFiles(entries) {
    if (state.mediaPickerBusy) {
      throw new Error("素材摘要仍在校验，请稍候。");
    }
    if (entries.length !== packet.materials.length) {
      throw new Error(
        `必须一次选择本组全部 ${packet.materials.length} 条 Dev 素材。`,
      );
    }
    const prepared = [];
    const seenMaterialKeys = new Set();
    for (const entry of entries) {
      const material = inspectSelectedMediaFile(
        entry.file,
        entry.material,
      );
      if (seenMaterialKeys.has(material.materialKey)) {
        throw new Error(`重复选择文件：${entry.file.name}`);
      }
      seenMaterialKeys.add(material.materialKey);
      prepared.push({ material, file: entry.file });
    }
    if (seenMaterialKeys.size !== packet.materials.length) {
      throw new Error("选择结果没有覆盖 packet 中的全部 Dev 素材。");
    }

    const verifiedFiles = new Map();
    state.mediaVerification.clear();
    setMediaPickerBusy(true);
    try {
      for (let index = 0; index < prepared.length; index += 1) {
        const { material, file } = prepared[index];
        state.mediaVerification.set(material.materialKey, {
          status: "verifying",
          progress: 0,
        });
        renderMaterialList();
        const digest = await sha256File(file, (progress) => {
          state.mediaVerification.set(material.materialKey, {
            status: "verifying",
            progress,
          });
          setMediaPickerMessage(
            `正在核对 ${index + 1} / ${prepared.length}：${
              file.name
            } · ${Math.round(progress * 100)}%`,
          );
          renderMaterialList();
        });
        if (digest !== String(material.sha256).toLowerCase()) {
          state.mediaVerification.set(material.materialKey, {
            status: "failed",
            progress: 1,
          });
          renderMaterialList();
          throw new Error(
            `${file.name} 的 SHA-256 与 packet 不一致；不能用于本次评审。`,
          );
        }
        state.mediaVerification.set(material.materialKey, {
          status: "verified",
          progress: 1,
        });
        verifiedFiles.set(material.materialKey, file);
        renderMaterialList();
      }
      state.mediaFiles.clear();
      for (const [materialKey, file] of verifiedFiles) {
        state.mediaFiles.set(materialKey, file);
      }
      setMediaPickerMessage(
        `已核对 ${verifiedFiles.size} 条 Dev 素材的文件名、大小与 SHA-256。`,
      );
      renderMaterialList();
      renderMediaSelection();
      return verifiedFiles.size;
    } finally {
      setMediaPickerBusy(false);
    }
  }

  async function fileFromDirectoryHandle(root, relativePath) {
    const segments = String(relativePath).split(/[\\/]/).filter(Boolean);
    if (
      segments.length === 0
      || segments.some((segment) => segment === "." || segment === "..")
    ) {
      throw new Error("packet 素材路径无效。");
    }
    let directory = root;
    for (const segment of segments.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(segment);
    }
    const handle = await directory.getFileHandle(segments.at(-1));
    return handle.getFile();
  }

  async function pickExactDirectory() {
    if (typeof window.showDirectoryPicker !== "function") {
      $("exact-files-input").click();
      return;
    }
    try {
      const root = await window.showDirectoryPicker({ mode: "read" });
      const entries = [];
      for (const material of packet.materials) {
        entries.push({
          material,
          file: await fileFromDirectoryHandle(root, material.file),
        });
      }
      const count = await verifyMediaFiles(entries);
      showToast(`已精确验证 ${count} 条 Dev 素材。`);
    } catch (error) {
      if (error?.name !== "AbortError") {
        setMediaPickerMessage(
          error instanceof Error ? error.message : String(error),
        );
        showToast(error instanceof Error ? error.message : String(error));
      }
    }
  }

  async function pickExactFiles(files) {
    try {
      const selected = [...files];
      const names = new Set();
      const entries = [];
      for (const file of selected) {
        if (names.has(file.name)) {
          throw new Error(`重复选择文件：${file.name}`);
        }
        names.add(file.name);
        entries.push({
          material: exactExpectedMaterial(file),
          file,
        });
      }
      const count = await verifyMediaFiles(entries);
      showToast(`已精确验证 ${count} 条 Dev 素材。`);
    } catch (error) {
      setMediaPickerMessage(
        error instanceof Error ? error.message : String(error),
      );
      showToast(error instanceof Error ? error.message : String(error));
    }
  }

  function buildWorksheet(completed) {
    const worksheet = clone(baseWorksheet);
    worksheet.reviewStatus = completed ? "completed" : "incomplete";
    worksheet.manifestId = state.meta.manifestId.trim();
    worksheet.reviewer = {
      key: state.meta.reviewerKey.trim(),
      name: state.meta.reviewerName.trim(),
      signingKeyId: state.meta.signingKeyId.trim(),
    };
    worksheet.confirmedAt = state.meta.confirmedAt;
    worksheet.checklist = worksheet.checklist.map((bound) => {
      const current = state.checklist[bound.checklistId];
      const result = {
        ...bound,
        decision: current.decision,
        note: current.note.trim(),
      };
      if (current.decision === "accept") {
        delete result.finalValue;
      } else if (
        current.decision === "change"
        || current.decision === "reject"
        || !completed
      ) {
        result.finalValue = clone(normalizeReviewValue(current.finalValue));
      }
      return result;
    });
    return worksheet;
  }

  function validId(value) {
    return typeof value === "string" && identifierPattern.test(value);
  }

  function addError(errors, section, message) {
    errors.push({ section, message });
  }

  function nonEmpty(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function validateRanges(errors) {
    const ids = new Set();
    for (const material of packet.materials) {
      const value = state.checklist[
        `material:${material.materialKey}`
      ].finalValue;
      if (!Array.isArray(value.ranges) || value.ranges.length === 0) {
        addError(errors, "materials", `${material.file} 至少需要一个时间段。`);
        continue;
      }
      for (const range of value.ranges) {
        if (!validId(range.id)) {
          addError(errors, "materials", `${material.file} 有无效的 Range ID。`);
        }
        if (ids.has(range.id)) {
          addError(errors, "materials", `Range ID 重复：${range.id}`);
        }
        ids.add(range.id);
        if (range.materialKey !== material.materialKey) {
          addError(errors, "materials", `${range.id} 绑定了错误素材。`);
        }
        if (
          !Number.isFinite(range.startSec)
          || !Number.isFinite(range.endSec)
          || range.startSec < 0
          || range.endSec <= range.startSec
          || range.endSec > material.durationSec
        ) {
          addError(
            errors,
            "materials",
            `${range.id} 的时间必须位于 0–${
              material.durationSec.toFixed(3)
            } 秒内。`,
          );
        }
        if (!nonEmpty(range.description)) {
          addError(errors, "materials", `${range.id} 缺少内容描述。`);
        }
      }
      const localIds = new Set(value.ranges.map((item) => item.id));
      if (!Array.isArray(value.mustKeepRangeIds)
        || value.mustKeepRangeIds.length === 0) {
        addError(errors, "materials", `${material.file} 缺少“必须保留”时间段。`);
      }
      if (!Array.isArray(value.suggestedDeleteRangeIds)
        || value.suggestedDeleteRangeIds.length === 0) {
        addError(errors, "materials", `${material.file} 缺少“建议删除”时间段。`);
      }
      if (
        new Set(value.mustKeepRangeIds).size
          !== value.mustKeepRangeIds.length
      ) {
        addError(errors, "materials", `${material.file} 的保留引用不能重复。`);
      }
      if (
        new Set(value.suggestedDeleteRangeIds).size
          !== value.suggestedDeleteRangeIds.length
      ) {
        addError(errors, "materials", `${material.file} 的删除引用不能重复。`);
      }
      for (const id of [
        ...value.mustKeepRangeIds,
        ...value.suggestedDeleteRangeIds,
      ]) {
        if (!localIds.has(id)) {
          addError(errors, "materials", `${material.file} 引用了不存在的 ${id}。`);
        }
      }
      for (const id of value.mustKeepRangeIds) {
        if (value.suggestedDeleteRangeIds.includes(id)) {
          addError(errors, "materials", `${id} 不能同时保留和删除。`);
        }
      }
      const keep = value.ranges.filter((range) =>
        value.mustKeepRangeIds.includes(range.id));
      const remove = value.ranges.filter((range) =>
        value.suggestedDeleteRangeIds.includes(range.id));
      for (const left of keep) {
        for (const right of remove) {
          if (
            Math.max(left.startSec, right.startSec)
              < Math.min(left.endSec, right.endSec)
          ) {
            addError(
              errors,
              "materials",
              `${left.id} 与建议删除的 ${right.id} 时间重叠。`,
            );
          }
        }
      }
    }
    return ids;
  }

  function validateEntityIds(errors) {
    const seen = new Set();
    for (const id of allEntityIds()) {
      if (!validId(id)) {
        addError(errors, "event", `无效的结构 ID：${id || "(空)"}`);
      }
      if (seen.has(id)) {
        addError(errors, "event", `结构 ID 重复：${id}`);
      }
      seen.add(id);
    }
  }

  function rangeExists(rangeIds, id) {
    return rangeIds.has(id);
  }

  function requireRangeRefs(errors, section, label, values, rangeIds) {
    if (!Array.isArray(values) || values.length === 0) {
      addError(errors, section, `${label} 至少选择一个时间段。`);
      return;
    }
    if (new Set(values).size !== values.length) {
      addError(errors, section, `${label} 有重复时间段。`);
    }
    for (const id of values) {
      if (!rangeExists(rangeIds, id)) {
        addError(errors, section, `${label} 引用了不存在的 ${id}。`);
      }
    }
  }

  function rangesAreOrdered(leftIds, rightIds) {
    if (!Array.isArray(leftIds) || !Array.isArray(rightIds)) return true;
    const materialOrder = new Map(
      packet.materialKeys.map((materialKey, index) => [materialKey, index]),
    );
    const rangeById = new Map(allRanges().map((range) => [range.id, range]));
    const leftRanges = leftIds.map((id) => rangeById.get(id));
    const rightRanges = rightIds.map((id) => rangeById.get(id));
    if (
      leftRanges.some((range) => !range)
      || rightRanges.some((range) => !range)
    ) {
      return true;
    }
    return leftRanges.every((left) =>
      rightRanges.every((right) => {
        const leftOrder = materialOrder.get(left.materialKey);
        const rightOrder = materialOrder.get(right.materialKey);
        return leftOrder < rightOrder
          || (
            leftOrder === rightOrder
            && left.endSec <= right.startSec
          );
      }));
  }

  function validateState() {
    const errors = [];
    if (state.mediaFiles.size !== packet.materials.length) {
      addError(
        errors,
        "materials",
        `请先完成全部 ${packet.materials.length} 条 Dev 素材的 SHA-256 核对。`,
      );
    }
    if (!validId(state.meta.manifestId)) {
      addError(errors, "event", "Manifest ID 格式无效。");
    }
    if (!validId(state.meta.reviewerKey)) {
      addError(errors, "event", "Reviewer ID 格式无效。");
    }
    if (!nonEmpty(state.meta.reviewerName)) {
      addError(errors, "event", "请填写 Reviewer 姓名。");
    }
    if (!validId(state.meta.signingKeyId)) {
      addError(errors, "event", "Signing key ID 格式无效。");
    }
    for (const item of baseWorksheet.checklist) {
      const current = state.checklist[item.checklistId];
      const section = stepForChecklist(item.checklistId)?.id || "event";
      if (!["accept", "change", "reject"].includes(current.decision)) {
        addError(errors, section, `${item.checklistId} 尚未选择人工决定。`);
      }
      if (
        current.decision === "accept"
        && item.machineProjection === null
      ) {
        addError(errors, section, `${item.checklistId} 没有可接受的完整机器建议。`);
      }
      if (
        (current.decision === "change" || current.decision === "reject")
        && item.machineProjection !== null
        && stableJson(normalizeReviewValue(current.finalValue))
          === stableJson(item.machineProjection)
      ) {
        addError(
          errors,
          section,
          `${item.checklistId} 的人工结论必须不同于机器建议。`,
        );
      }
      if (!nonEmpty(current.note)) {
        addError(errors, section, `${item.checklistId} 缺少评审备注。`);
      }
    }

    const event = state.checklist["event-boundary"].finalValue;
    if (!validId(event.caseId)) addError(errors, "event", "Case ID 无效。");
    if (!nonEmpty(event.title)) addError(errors, "event", "事件标题不能为空。");
    if (event.eventKey !== packet.group) {
      addError(errors, "event", "Event key 必须保持 packet 绑定值。");
    }
    if (stableJson(event.materialKeys) !== stableJson(packet.materialKeys)) {
      addError(errors, "event", "素材顺序必须与 packet 完全一致。");
    }
    if (!nonEmpty(event.humanReference?.summary)) {
      addError(errors, "event", "人工参考摘要不能为空。");
    }
    if (
      !Array.isArray(event.humanReference?.notes)
      || event.humanReference.notes.length === 0
      || event.humanReference.notes.some((item) => !nonEmpty(item))
    ) {
      addError(errors, "event", "边界备注至少填写一条。");
    }
    const normalizedBoundaryNotes = event.humanReference.notes.map(
      (item) => typeof item === "string" ? item.trim() : item,
    );
    if (
      new Set(normalizedBoundaryNotes).size
        !== normalizedBoundaryNotes.length
    ) {
      addError(errors, "event", "边界备注不能重复。");
    }
    if (
      new Set(event.stressors).size !== event.stressors.length
      || event.stressors.some((item) =>
        !bootstrap.enums.stressConditions.includes(item))
    ) {
      addError(errors, "event", "压力条件包含重复或不支持的值。");
    }
    if (event.humanReference?.frameAccurateReplicationRequired !== false) {
      addError(errors, "event", "人工参考不能要求逐帧复刻。");
    }

    const rangeIds = validateRanges(errors);
    for (const beat of [
      "setup",
      "action",
      "obstacle",
      "turn",
      "reaction",
      "result",
      "ending",
    ]) {
      const value = state.checklist[`beat:${beat}`].finalValue;
      const expectedRole = beat === "action" ? "attempt" : beat;
      if (value.role !== expectedRole) {
        addError(errors, "beats", `${labels.beats[beat]}的 role 不匹配。`);
      }
      if (!nonEmpty(value.summary)) {
        addError(errors, "beats", `${labels.beats[beat]}缺少摘要。`);
      }
      requireRangeRefs(
        errors,
        "beats",
        labels.beats[beat],
        value.rangeIds,
        rangeIds,
      );
    }

    const techniques = state.checklist.techniques.finalValue;
    if (techniques.available.length === 0) {
      addError(errors, "techniques", "至少标记一个可用技法。");
    }
    if (techniques.unavailable.length === 0) {
      addError(errors, "techniques", "至少标记一个不可用技法。");
    }
    const techniqueStatuses = new Map();
    for (const [status, values] of [
      ["available", techniques.available],
      ["unavailable", techniques.unavailable],
    ]) {
      for (const item of values) {
        if (techniqueStatuses.has(item.technique)) {
          addError(errors, "techniques", `${item.technique} 被重复或冲突标记。`);
        }
        techniqueStatuses.set(item.technique, status);
        if (!bootstrap.enums.narrativeTechniques.includes(item.technique)) {
          addError(errors, "techniques", `不支持的技法：${item.technique}`);
        }
        if (!nonEmpty(item.rationale)) {
          addError(
            errors,
            "techniques",
            `${labels.techniques[item.technique] || item.technique}缺少判断依据。`,
          );
        }
        if (status === "available") {
          requireRangeRefs(
            errors,
            "techniques",
            labels.techniques[item.technique] || item.technique,
            item.evidenceRangeIds,
            rangeIds,
          );
        } else {
          if (
            new Set(item.evidenceRangeIds).size
              !== item.evidenceRangeIds.length
          ) {
            addError(
              errors,
              "techniques",
              `${item.technique} 的反例证据不能重复。`,
            );
          }
          for (const id of item.evidenceRangeIds) {
            if (!rangeIds.has(id)) {
              addError(errors, "techniques", `${item.technique} 引用了不存在的 ${id}。`);
            }
          }
        }
      }
    }
    if (!techniques.available.some(
      (item) => item.technique === "reversal",
    )) {
      addError(
        errors,
        "techniques",
        "当前单 Case 必须把 reversal 标为可用并绑定真实反转。",
      );
    }

    const negative = state.checklist["negative-examples"].finalValue;
    if (negative.setupPayoffPairs.length === 0) {
      addError(errors, "negative", "至少填写一个铺垫兑现配对。");
    }
    for (const item of negative.setupPayoffPairs) {
      if (!techniques.available.some(
        (entry) => entry.technique === item.technique,
      )) {
        addError(errors, "negative", `${item.id} 的技法未标记为可用。`);
      }
      requireRangeRefs(
        errors,
        "negative",
        `${item.id} 的铺垫`,
        item.setupRangeIds,
        rangeIds,
      );
      requireRangeRefs(
        errors,
        "negative",
        `${item.id} 的兑现`,
        item.payoffRangeIds,
        rangeIds,
      );
      if (!nonEmpty(item.rationale)) {
        addError(errors, "negative", `${item.id} 缺少判断依据。`);
      }
      if (!rangesAreOrdered(
        item.setupRangeIds,
        item.payoffRangeIds,
      )) {
        addError(
          errors,
          "negative",
          `${item.id} 的全部铺垫时间段必须早于全部兑现时间段。`,
        );
      }
    }
    for (const kind of ["authentic", "false_positive"]) {
      if (!negative.reversals.some((item) => item.kind === kind)) {
        addError(
          errors,
          "negative",
          kind === "authentic" ? "缺少真实反转。" : "缺少伪反转负例。",
        );
      }
    }
    for (const item of negative.reversals) {
      if (!bootstrap.enums.reversalKinds.includes(item.kind)) {
        addError(errors, "negative", `${item.id} 的反转类型无效。`);
      }
      requireRangeRefs(
        errors,
        "negative",
        `${item.id} 的预期`,
        item.expectationRangeIds,
        rangeIds,
      );
      requireRangeRefs(
        errors,
        "negative",
        `${item.id} 的结果`,
        item.outcomeRangeIds,
        rangeIds,
      );
      if (
        !nonEmpty(item.audienceExpectation)
        || !nonEmpty(item.actualOutcome)
        || !nonEmpty(item.rationale)
      ) {
        addError(errors, "negative", `${item.id} 的预期、结果和依据都必须填写。`);
      }
      if (!rangesAreOrdered(
        item.expectationRangeIds,
        item.outcomeRangeIds,
      )) {
        addError(
          errors,
          "negative",
          `${item.id} 的全部预期证据必须早于全部结果证据。`,
        );
      }
    }
    if (
      techniques.available.some((item) => item.technique === "reversal")
      && !negative.reversals.some((item) => item.kind === "authentic")
    ) {
      addError(errors, "negative", "可用 reversal 必须绑定真实反转。");
    }
    if (
      techniques.available.some((item) => item.technique === "open_loop")
      && !negative.setupPayoffPairs.some(
        (item) => item.technique === "open_loop",
      )
    ) {
      addError(errors, "negative", "可用 open_loop 必须绑定铺垫兑现。");
    }

    const broll = state.checklist["broll-pairs"].finalValue;
    for (const relation of ["relevant", "unrelated"]) {
      if (!broll.some((item) => item.relation === relation)) {
        addError(
          errors,
          "broll",
          relation === "relevant" ? "缺少相关 B-roll。" : "缺少不相关 B-roll。",
        );
      }
    }
    for (const item of broll) {
      if (!bootstrap.enums.brollRelations.includes(item.relation)) {
        addError(errors, "broll", `${item.id} 的 B-roll 关系无效。`);
      }
      if (
        !rangeIds.has(item.dialogueRangeId)
        || !rangeIds.has(item.visualRangeId)
      ) {
        addError(errors, "broll", `${item.id} 引用了不存在的时间段。`);
      }
      if (item.dialogueRangeId === item.visualRangeId) {
        addError(errors, "broll", `${item.id} 的语义和视觉不能是同一时间段。`);
      }
      if (!nonEmpty(item.rationale)) {
        addError(errors, "broll", `${item.id} 缺少判断依据。`);
      }
    }

    const cuts = state.checklist["cut-points"].finalValue;
    for (const kind of ["allowed", "forbidden"]) {
      if (!cuts.some((item) => item.kind === kind)) {
        addError(
          errors,
          "cuts",
          kind === "allowed" ? "缺少允许切点。" : "缺少禁止切点。",
        );
      }
    }
    for (const item of cuts) {
      if (!bootstrap.enums.cutPointKinds.includes(item.kind)) {
        addError(errors, "cuts", `${item.id} 的切点类型无效。`);
      }
      const material = materialByKey.get(item.materialKey);
      if (
        !material
        || !Number.isFinite(item.atSec)
        || item.atSec < 0
        || item.atSec > material.durationSec
      ) {
        addError(errors, "cuts", `${item.id} 的时间点超出素材范围。`);
      }
      if (!nonEmpty(item.rationale)) {
        addError(errors, "cuts", `${item.id} 缺少判断依据。`);
      }
    }

    const music = state.checklist["music-windows"].finalValue;
    for (const kind of ["entry", "emotion_change", "exit"]) {
      if (!music.some((item) => item.kind === kind)) {
        addError(errors, "music", `缺少 ${kind} 音乐窗口。`);
      }
    }
    for (const item of music) {
      if (!bootstrap.enums.musicWindowKinds.includes(item.kind)) {
        addError(errors, "music", `${item.id} 的音乐窗口类型无效。`);
      }
      const material = materialByKey.get(item.materialKey);
      if (
        !material
        || !Number.isFinite(item.startSec)
        || !Number.isFinite(item.endSec)
        || item.startSec < 0
        || item.endSec <= item.startSec
        || item.endSec > material.durationSec
      ) {
        addError(errors, "music", `${item.id} 的时间窗口超出素材范围。`);
      }
      if (item.kind === "emotion_change" && !nonEmpty(item.emotion)) {
        addError(errors, "music", `${item.id} 缺少情绪变化描述。`);
      }
      if (!nonEmpty(item.rationale)) {
        addError(errors, "music", `${item.id} 缺少判断依据。`);
      }
    }
    validateEntityIds(errors);
    return errors;
  }

  function renderErrors(errors) {
    const summary = $("error-summary");
    if (errors.length === 0) {
      summary.hidden = true;
      $("error-list").replaceChildren();
      return;
    }
    summary.hidden = false;
    $("error-count").textContent = `${errors.length} 项`;
    const list = $("error-list");
    list.replaceChildren();
    for (const error of errors.slice(0, 30)) {
      const item = document.createElement("li");
      const target = button(error.message, "button-ghost button-small", () => {
        $(`section-${error.section}`)?.scrollIntoView({
          block: "start",
          behavior: "smooth",
        });
      });
      item.append(target);
      list.append(item);
    }
    summary.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  function downloadJson(value, filename) {
    const bytes = new TextEncoder().encode(
      `${JSON.stringify(value, null, 2)}\n`,
    );
    const blob = new Blob([bytes], { type: "application/json;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  }

  function outputFilename(suffix) {
    return `${safePrefix(packet.group)}.${suffix}.worksheet.json`;
  }

  function saveDraft() {
    const worksheet = buildWorksheet(false);
    saveLocalDraft();
    downloadJson(worksheet, outputFilename("draft"));
    showToast("草稿已导出。");
  }

  function exportCompleted() {
    const errors = validateState();
    renderErrors(errors);
    if (errors.length > 0) return;
    const accepted = window.confirm(
      "确认已经完整看片、听声，并由当前 reviewer 对每项结论负责？",
    );
    if (!accepted) return;
    state.meta.confirmedAt = new Date().toISOString();
    const worksheet = buildWorksheet(true);
    saveLocalDraft();
    downloadJson(worksheet, outputFilename("completed"));
    renderAll();
    showToast("完成清单已导出，可进入本地签名。");
  }

  function validateImportedWorksheet(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("草稿必须是 JSON 对象。");
    }
    if (value.schemaVersion !== baseWorksheet.schemaVersion) {
      throw new Error("草稿 schemaVersion 不匹配。");
    }
    if (
      value.packetId !== baseWorksheet.packetId
      || value.packetDigestSha256 !== baseWorksheet.packetDigestSha256
    ) {
      throw new Error("草稿不属于当前 packet。");
    }
    if (
      !Array.isArray(value.checklist)
      || value.checklist.length !== baseWorksheet.checklist.length
    ) {
      throw new Error("草稿 checklist 数量不匹配。");
    }
    const importedById = new Map(
      value.checklist.map((item) => [item?.checklistId, item]),
    );
    for (const bound of baseWorksheet.checklist) {
      const imported = importedById.get(bound.checklistId);
      if (
        !imported
        || imported.kind !== bound.kind
        || imported.required !== true
        || imported.machineProjectionDigestSha256
          !== bound.machineProjectionDigestSha256
        || stableJson(imported.machineProjection)
          !== stableJson(bound.machineProjection)
      ) {
        throw new Error(`草稿篡改或缺少 ${bound.checklistId}。`);
      }
    }
    return value;
  }

  function isDataObject(value) {
    return Boolean(
      value
      && typeof value === "object"
      && !Array.isArray(value),
    );
  }

  function assertObjectArray(value, label, nestedArrays = []) {
    if (!Array.isArray(value) || value.some((item) => !isDataObject(item))) {
      throw new Error(`${label} 结构无效。`);
    }
    for (const item of value) {
      for (const key of nestedArrays) {
        if (!Array.isArray(item[key])) {
          throw new Error(`${label}.${key} 结构无效。`);
        }
      }
    }
  }

  function assertRenderableFinalValue(bound, value) {
    const label = `草稿 ${bound.checklistId}`;
    if (bound.kind === "event_boundary") {
      if (
        !isDataObject(value)
        || !Array.isArray(value.materialKeys)
        || !Array.isArray(value.stressors)
        || !isDataObject(value.humanReference)
        || !Array.isArray(value.humanReference.notes)
      ) {
        throw new Error(`${label} 结构无效。`);
      }
      return;
    }
    if (bound.kind === "material") {
      if (
        !isDataObject(value)
        || !Array.isArray(value.mustKeepRangeIds)
        || !Array.isArray(value.suggestedDeleteRangeIds)
      ) {
        throw new Error(`${label} 结构无效。`);
      }
      assertObjectArray(value.ranges, `${label}.ranges`);
      return;
    }
    if (bound.kind === "story_beat") {
      if (!isDataObject(value) || !Array.isArray(value.rangeIds)) {
        throw new Error(`${label} 结构无效。`);
      }
      return;
    }
    if (bound.kind === "techniques") {
      if (!isDataObject(value)) throw new Error(`${label} 结构无效。`);
      assertObjectArray(
        value.available,
        `${label}.available`,
        ["evidenceRangeIds"],
      );
      assertObjectArray(
        value.unavailable,
        `${label}.unavailable`,
        ["evidenceRangeIds"],
      );
      return;
    }
    if (bound.kind === "negative_examples") {
      if (!isDataObject(value)) throw new Error(`${label} 结构无效。`);
      assertObjectArray(
        value.setupPayoffPairs,
        `${label}.setupPayoffPairs`,
        ["setupRangeIds", "payoffRangeIds"],
      );
      assertObjectArray(
        value.reversals,
        `${label}.reversals`,
        ["expectationRangeIds", "outcomeRangeIds"],
      );
      return;
    }
    if (
      bound.kind === "broll_pairs"
      || bound.kind === "cut_points"
      || bound.kind === "music_windows"
    ) {
      assertObjectArray(value, label);
    }
  }

  function applyWorksheet(value) {
    const worksheet = validateImportedWorksheet(value);
    const nextMeta = {
      manifestId: typeof worksheet.manifestId === "string"
        ? worksheet.manifestId
        : "",
      reviewerKey: typeof worksheet.reviewer?.key === "string"
        ? worksheet.reviewer.key
        : "",
      reviewerName: typeof worksheet.reviewer?.name === "string"
        ? worksheet.reviewer.name
        : "",
      signingKeyId: typeof worksheet.reviewer?.signingKeyId === "string"
        ? worksheet.reviewer.signingKeyId
        : "",
      confirmedAt: typeof worksheet.confirmedAt === "string"
        ? worksheet.confirmedAt
        : "",
    };
    const importedById = new Map(
      worksheet.checklist.map((item) => [item.checklistId, item]),
    );
    const nextChecklist = {};
    for (const bound of baseWorksheet.checklist) {
      const imported = importedById.get(bound.checklistId);
      const decision = ["accept", "change", "reject"].includes(
        imported.decision,
      )
        ? imported.decision
        : null;
      const finalValue = decision === "accept"
        ? clone(bound.machineProjection)
        : clone(
          Object.prototype.hasOwnProperty.call(imported, "finalValue")
            ? imported.finalValue
            : bootstrap.finalValueTemplates[bound.checklistId],
        );
      assertRenderableFinalValue(bound, finalValue);
      nextChecklist[bound.checklistId] = {
        decision,
        note: typeof imported.note === "string" ? imported.note : "",
        finalValue,
      };
    }
    const previousMeta = state.meta;
    const previousChecklist = state.checklist;
    state.meta = nextMeta;
    state.checklist = nextChecklist;
    try {
      renderAll();
      markChanged();
    } catch (error) {
      state.meta = previousMeta;
      state.checklist = previousChecklist;
      renderAll();
      throw error;
    }
  }

  function saveLocalDraft() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(buildWorksheet(false)));
    } catch {
      // Some file:// browser configurations intentionally disable storage.
    }
  }

  function restoreLocalDraft() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return false;
      applyWorksheet(JSON.parse(raw));
      return true;
    } catch {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        // Storage can be unavailable for file:// origins.
      }
      return false;
    }
  }

  async function importDraftFile(file) {
    try {
      const value = JSON.parse(await file.text());
      applyWorksheet(value);
      showToast("草稿已载入。");
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  }

  function bindStaticEvents() {
    $("material-select").addEventListener("change", (event) => {
      state.currentMaterialKey = event.currentTarget.value;
      renderMediaSelection();
    });
    $("playback-rate").addEventListener("change", (event) => {
      $("media-player").playbackRate = Number(event.currentTarget.value);
    });
    $("media-player").addEventListener("timeupdate", () => {
      $("player-current-time").textContent =
        `${currentPlayerTime().toFixed(3)}s`;
    });
    $("media-player").addEventListener("error", () => {
      showToast("当前浏览器无法解码此素材；可用系统播放器看片并手动填秒数。");
    });
    $("copy-current-time-button").addEventListener("click", async () => {
      const value = currentPlayerTime().toFixed(3);
      try {
        await navigator.clipboard.writeText(value);
        showToast(`已复制 ${value}`);
      } catch {
        showToast(`当前时间：${value}`);
      }
    });
    $("pick-directory-button").addEventListener("click", pickExactDirectory);
    $("pick-files-button").addEventListener("click", () =>
      $("exact-files-input").click());
    $("exact-files-input").addEventListener("change", (event) => {
      pickExactFiles(event.currentTarget.files || []);
      event.currentTarget.value = "";
    });
    $("import-draft-button").addEventListener("click", () =>
      $("import-draft-input").click());
    $("import-draft-input").addEventListener("change", (event) => {
      const file = event.currentTarget.files?.[0];
      if (file) importDraftFile(file);
      event.currentTarget.value = "";
    });
    $("save-draft-button").addEventListener("click", saveDraft);
    $("export-completed-button").addEventListener("click", exportCompleted);
    window.addEventListener("beforeunload", clearActiveObjectUrl);
  }

  function initializeMediaPickerCopy() {
    const directorySupported =
      typeof window.showDirectoryPicker === "function";
    $("pick-directory-button").hidden = !directorySupported;
    state.mediaPickerDefaultMessage = directorySupported
      ? `目录模式只读取 packet 指定的 ${packet.materials.length} 个文件，不遍历目录。`
      : `请一次选择清单中的 ${packet.materials.length} 个文件；页面不会扫描目录。`;
    setMediaPickerMessage();
  }

  function initialize() {
    renderPageIdentity();
    renderMaterialList();
    renderMediaSelection();
    initializeMediaPickerCopy();
    bindStaticEvents();
    const restored = restoreLocalDraft();
    if (!restored) renderAll();
    if (restored) showToast("已恢复本机草稿。");
  }

  Object.defineProperty(window, "__clipiqEditorialReviewForm", {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({
      getWorksheet: (completed = false) => clone(buildWorksheet(completed)),
      validate: () => clone(validateState()),
      loadWorksheet: (value) => applyWorksheet(clone(value)),
      packetDigestSha256: packet.packetDigestSha256,
      sha256Text: (value) => sha256Bytes(
        new TextEncoder().encode(String(value)),
      ),
      sha256File: (file) => sha256File(file),
      verifyExactFiles: (files) => verifyMediaFiles(
        [...files].map((file) => ({
          material: exactExpectedMaterial(file),
          file,
        })),
      ),
    }),
  });

  initialize();
})();
