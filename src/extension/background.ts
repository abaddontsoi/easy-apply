import { stashCapturedJob } from "@/extension/storage";

const MENU_ID = "send-selection-to-cover-desk";

if (typeof chrome !== "undefined") {
  void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

  chrome.runtime?.onInstalled.addListener(() => {
    void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
    chrome.contextMenus?.removeAll(() => {
      chrome.contextMenus?.create({
        id: MENU_ID,
        title: "傳送到函箋撰寫求職信",
        contexts: ["selection"],
      });
    });
  });

  chrome.contextMenus?.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID) return;
    const text = (info.selectionText ?? "").trim();
    if (!text) return;
    void (async () => {
      await stashCapturedJob({
        company: "",
        role: (tab?.title ?? "").split(/\s*(?:\||—|-)\s*/)[0]?.slice(0, 120) ?? "",
        text: info.pageUrl ? `${info.pageUrl}\n\n${text}` : text,
      });
      if (tab?.id != null && chrome.sidePanel?.open) {
        await chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
      } else {
        await chrome.tabs.create({ url: chrome.runtime.getURL("desk.html#/") });
      }
    })();
  });
}
