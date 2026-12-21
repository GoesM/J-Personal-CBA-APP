(() => {
  const ledger = document.querySelector("#ai-show-ledger");
  const draft = document.querySelector("#ai-show-draft");
  function viewLedger(show) {
    document.body.classList.toggle("ai-show-ledger", show);
    ledger.setAttribute("aria-pressed", String(show));
    draft.setAttribute("aria-pressed", String(!show));
  }
  ledger.onclick = () => viewLedger(true);
  draft.onclick = () => viewLedger(false);
  document.querySelector(".nav").addEventListener("click", (event) => {
    if (event.target.closest("[data-page]")) viewLedger(true);
  });
  for (const trigger of document.querySelectorAll(
    '[data-mode="record"], #ai-toggle',
  )) {
    trigger.addEventListener("click", () => viewLedger(false));
  }
})();
