(() => {
  const template = document.querySelector("#telegramPresetMessage");

  function getPreviewLinks(content) {
    const links = new Set();
    for (const line of content.split("\n")) {
      const value = line.trim();
      if (!/^https?:\/\/\S+$/i.test(value)) continue;
      try {
        const url = new URL(value);
        if (!url.username && !url.password) links.add(url.href);
      } catch {
        // A malformed link stays in the draft as text.
      }
    }
    return links;
  }

  function bindMessageList(panel, onCount, onEdit) {
    const list = panel.querySelector(".telegram-preset-list");
    const add = panel.querySelector("[data-preset-add]");

    function updateOrder() {
      const rows = Array.from(list.children);
      onCount?.(rows.length);
      rows.forEach((row, index) => {
        row.querySelector("[data-preset-order]").textContent = `第 ${index + 1} 条`;
        row.querySelector("[data-preset-up]").disabled = index === 0;
        row.querySelector("[data-preset-down]").disabled = index === rows.length - 1;
      });
    }

    function appendMessage(content="", focus=false) {
      const row = template.content.firstElementChild.cloneNode(true);
      const textarea = row.querySelector("textarea");
      const up = row.querySelector("[data-preset-up]");
      const down = row.querySelector("[data-preset-down]");
      const preview = row.querySelector(".telegram-preset-preview");
      const images = preview.querySelector(".telegram-preset-images");
      const imageError = preview.querySelector("[data-preset-image-error]");
      textarea.value = content;
      let links = getPreviewLinks(content);
      preview.hidden = links.size === 0;

      textarea.addEventListener("input", () => {
        links = getPreviewLinks(textarea.value);
        preview.hidden = links.size === 0;
        images.replaceChildren();
        imageError.hidden = true;
        onEdit();
      });
      preview.querySelector("[data-preset-preview-image]").addEventListener("click", () => {
        images.replaceChildren();
        imageError.hidden = true;

        for (const link of links) {
          const image = document.createElement("img");
          image.className = "telegram-preset-image";
          image.alt = "图床图片预览";
          image.referrerPolicy = "no-referrer";
          image.hidden = true;
          image.addEventListener("load", () => { image.hidden = false; }, { once: true });
          image.addEventListener("error", () => {
            if (image.parentNode !== images) return;
            image.remove();
            imageError.hidden = false;
          }, { once: true });
          images.append(image);
          image.src = link;
        }
      });

      up.addEventListener("click", () => {
        list.insertBefore(row, row.previousElementSibling);
        updateOrder();
        onEdit();
        (up.disabled ? textarea : up).focus();
      });
      down.addEventListener("click", () => {
        list.insertBefore(row.nextElementSibling, row);
        updateOrder();
        onEdit();
        (down.disabled ? textarea : down).focus();
      });
      row.querySelector("[data-preset-remove]").addEventListener("click", () => {
        const adjacent = row.nextElementSibling || row.previousElementSibling;
        row.remove();
        updateOrder();
        onEdit();
        (adjacent?.querySelector("textarea") ?? add).focus();
      });

      list.append(row);
      updateOrder();
      if (focus) textarea.focus();
    }

    add.addEventListener("click", () => {
      appendMessage("", true);
      onEdit();
    });

    return {
      read: () => [...list.querySelectorAll("textarea")].map((field) => field.value.trim()),
      load(messages) {
        list.replaceChildren();
        for (const content of messages) appendMessage(content);
        updateOrder();
      }
    };
  }

  const welcome = document.querySelector("#telegramWelcomePreset");
  const welcomeCount = welcome.querySelector("[data-preset-count]");
  const welcomeMessages = bindMessageList(welcome, (count) => {
    welcomeCount.textContent = count ? `${count} 条` : "未设置";
  }, () => markEdited("welcome"));

  const commands = document.querySelector("#telegramCommandPresets");
  const commandList = commands.querySelector("[data-preset-command-list]");
  const commandCount = commands.querySelector("[data-preset-command-count]");
  const addCommandButton = commands.querySelector("[data-preset-add-command]");
  const commandTemplate = document.querySelector("#telegramPresetCommand");
  const commandNamePattern = /^[a-z0-9_]{1,32}$/;
  let nextCommandId = 0;

  function readCommandName(input) {
    return input.value.trim().replace(/^\//, "");
  }

  function updateCommands() {
    const editors = Array.from(commandList.children);
    const names = editors.map((editor) => readCommandName(editor.querySelector("[data-preset-command-name]")));
    const counts = new Map();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    commandCount.textContent = editors.length ? `${editors.length} 个命令` : "未设置";

    editors.forEach((editor, index) => {
      const name = names[index];
      const input = editor.querySelector("[data-preset-command-name]");
      const error = editor.querySelector("[data-preset-command-error]");
      editor.querySelector("[data-preset-command-label]").textContent = name ? "/" + name : "未命名命令";

      let message = "";
      if (name && !commandNamePattern.test(name)) message = "命令名称只能用 1–32 位小写字母、数字或下划线。";
      else if (name === "start") message = "/start 已用于 Bot 的启动流程。";
      else if (name && counts.get(name) > 1) message = "这个命令名称已存在。";
      error.textContent = message;
      error.hidden = !message;
      input.setAttribute("aria-invalid", String(Boolean(message)));
    });
  }

  function addCommand(name = "", open = true, messages = []) {
    const editor = commandTemplate.content.firstElementChild.cloneNode(true);
    const input = editor.querySelector("[data-preset-command-name]");
    const error = editor.querySelector("[data-preset-command-error]");
    error.id = `telegramPresetCommandError-${++nextCommandId}`;
    input.setAttribute("aria-describedby", error.id);
    input.value = name;
    editor.open = open;
    const messageCount = editor.querySelector("[data-preset-command-message-count]");
    bindMessageList(editor, (count) => {
      messageCount.textContent = `${count} 条消息`;
    }, () => markEdited("commands")).load(messages);

    input.addEventListener("input", () => {
      updateCommands();
      markEdited("commands");
    });
    input.addEventListener("change", () => {
      const command = readCommandName(input);
      if (commandNamePattern.test(command)) input.value = "/" + command;
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      }
    });
    editor.querySelector("[data-preset-remove-command]").addEventListener("click", () => {
      editor.remove();
      updateCommands();
      markEdited("commands");
      addCommandButton.focus();
    });

    commandList.append(editor);
    updateCommands();
    if (open) input.focus();
  }

  addCommandButton.addEventListener("click", () => {
    addCommand();
    markEdited("commands");
  });

  const statusLine = document.querySelector("#telegramPresetStatus");
  const reloadButton = document.querySelector("[data-preset-reload]");
  const saveButtons = [...document.querySelectorAll("[data-preset-save]")];
  let context = { key: "", connected: false, supported: false };
  let revision = null;
  let loading = false;
  let saving = false;
  let loadFailed = false;
  const dirty = new Set();

  function updateSaveButtons() {
    for (const button of saveButtons) {
      button.disabled = !context.connected || !context.supported || revision === null || loading || saving
        || !dirty.has(button.dataset.presetSave);
    }
    reloadButton.disabled = !context.connected || loading || saving;
  }

  function showPresetStatus(message, { retry = false, error = false } = {}) {
    statusLine.textContent = message;
    statusLine.classList.toggle("telegram-preset-error", error);
    reloadButton.hidden = !retry;
    statusLine.parentElement.hidden = !message && !retry;
  }

  function markEdited(section) {
    dirty.add(section);
    updateSaveButtons();
  }

  function fillPresets(presets, preserveDraft = false) {
    if (!preserveDraft || !dirty.has("welcome")) welcomeMessages.load(presets.welcome);
    if (!preserveDraft || !dirty.has("commands")) {
      commandList.replaceChildren();
      for (const command of presets.commands) addCommand("/" + command.name, false, command.messages);
      updateCommands();
    }
    if (!preserveDraft) dirty.clear();
  }

  async function loadPresets({ discardDraft = false } = {}) {
    if (loading || saving || !context.connected || !context.supported) return;
    const source = context;
    loading = true;
    updateSaveButtons();
    showPresetStatus("正在读取 NBM 的消息预设…");
    try {
      const presets = await requestGoRelay("presetsGet", source.identity);
      if (source.key !== context.key) return;
      revision = presets.revision;
      fillPresets(presets, !discardDraft);
      loadFailed = false;
      showPresetStatus("");
    } catch (error) {
      if (source.key !== context.key) return;
      loadFailed = true;
      showPresetStatus(error.message, { retry: true, error: true });
    } finally {
      loading = false;
      updateSaveButtons();
      if (source.key !== context.key && context.connected && context.supported) void loadPresets();
    }
  }

  function readPresetSection(section) {
    if (section === "welcome") return welcomeMessages.read();
    return [...commandList.children].map((editor) => ({
      name: readCommandName(editor.querySelector("[data-preset-command-name]")),
      messages: [...editor.querySelectorAll("textarea")].map((field) => field.value.trim())
    }));
  }

  async function savePresetSection(section) {
    if (revision === null || !context.connected || !context.supported || saving || loading) return;
    const source = context;
    const entries = readPresetSection(section);
    const before = JSON.stringify(entries);
    if (new TextEncoder().encode(before).length > 48 * 1024) {
      showPresetStatus("预设配置总大小超过 48 KiB。", { error: true });
      return;
    }
    saving = true;
    updateSaveButtons();
    showPresetStatus("正在保存到 NBM…");
    try {
      const saved = await requestGoRelay("presetsSave", { ...source.identity, revision, [section]: entries });
      if (source.key !== context.key) return;
      revision = saved.revision;
      if (before === JSON.stringify(readPresetSection(section))) dirty.delete(section);
      showPresetStatus("已保存到 NBM");
    } catch (error) {
      if (source.key !== context.key) return;
      showPresetStatus(error.message, { retry: error.message.includes("重新载入"), error: true });
    } finally {
      saving = false;
      updateSaveButtons();
      if (source.key !== context.key && context.connected && context.supported) void loadPresets();
    }
  }

  globalThis.refreshTelegramPresets = (view) => {
    const { status } = view;
    const supported = Boolean(status?.conversation_presets && status.configured);
    const identity = { bot_id: status?.bot_id, admin_id: status?.admin_id };
    const key = status?.configured ? [view.endpoint, identity.bot_id, identity.admin_id].join("|") : "";
    const changed = context.key !== key;
    const reconnected = view.connected && !context.connected;
    context = { key, identity, supported, connected: view.connected === true };
    if (changed) {
      revision = null;
      loadFailed = false;
      fillPresets({ welcome: [], commands: [] });
    }
    if (!context.connected) showPresetStatus("连接到 NBM 后可保存消息预设。");
    else if (!supported) showPresetStatus("当前 NBM 尚未启用消息预设。");
    else if (revision === null && (!loadFailed || reconnected)) void loadPresets();
    else if (reconnected && !dirty.size && !saving) void loadPresets();
    else if (reconnected) showPresetStatus("");
    updateSaveButtons();
  };

  for (const button of saveButtons) {
    button.addEventListener("click", () => savePresetSection(button.dataset.presetSave));
  }
  reloadButton.addEventListener("click", () => { void loadPresets({ discardDraft: true }); });
  globalThis.refreshTelegramPresets(goRelayViewState);
})();
