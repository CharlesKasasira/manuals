import { useEffect } from "react";

export function confirmDiscard() {
  return window.confirm("Discard your unsaved manual changes?");
}

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    function unload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function navigate(event: Event) {
      if (!confirmDiscard()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    function click(event: MouseEvent) {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      if (link.pathname !== location.pathname || link.search !== location.search) navigate(event);
    }
    // App Router history traversals can stay in the current document, so
    // beforeunload alone cannot catch the browser's Back and Forward buttons.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    function traverse(event: Event) {
      if (event.cancelable && "navigationType" in event && event.navigationType === "traverse") navigate(event);
    }
    navigation?.addEventListener("navigate", traverse);
    window.addEventListener("beforeunload", unload);
    window.addEventListener("manualflow:navigate", navigate);
    document.addEventListener("click", click, true);
    return () => {
      navigation?.removeEventListener("navigate", traverse);
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("manualflow:navigate", navigate);
      document.removeEventListener("click", click, true);
    };
  }, [dirty]);
}
