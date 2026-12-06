import { stageFullDeskJob, stashCapturedJob } from "@/extension/storage";
import { splitJobTitle } from "@/extension/tab-capture";
import type { SelectedJob } from "@/lib/selected-job";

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
      const openSidePanel = chrome.sidePanel?.open;
      await sendSelectionToWritingSurface(
        {
          company: "",
          role: roleFromTabTitle(tab?.title ?? ""),
          text: info.pageUrl ? `${info.pageUrl}\n\n${text}` : text,
        },
        tab?.id,
        openSidePanel ? (options) => openSidePanel.call(chrome.sidePanel, options) : undefined,
        () => chrome.tabs.create({ url: chrome.runtime.getURL("desk.html#/") }),
      );
    })();
  });
}

export function roleFromTabTitle(title: string): string {
  return splitJobTitle(title)[0]?.slice(0, 120) ?? "";
}

export async function sendSelectionToWritingSurface(
  job: SelectedJob,
  tabId: number | undefined,
  openSidePanel: ((options: { tabId: number }) => Promise<void>) | undefined,
  openDesk: () => Promise<unknown>,
): Promise<"panel" | "desk"> {
  if (tabId != null && openSidePanel) {
    try {
      await openSidePanel({ tabId });
      await stashCapturedJob(job);
      return "panel";
    } catch {
      // open() exists but rejected, so the full desk has to receive the job.
    }
  }
  await stageFullDeskJob(job);
  await openDesk();
  return "desk";
}
