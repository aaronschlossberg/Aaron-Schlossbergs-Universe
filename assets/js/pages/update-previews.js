document.querySelectorAll(".u-expand").forEach(details => {
    const button = details.querySelector(".u-collapse");
    const summary = details.querySelector("summary");
    const reader = details.querySelector(".u-reader");
    const article = details.closest("article");
    if (!reader || !button || !summary) return;

    // Keep the native summary available for closing when JavaScript is off.
    button.hidden = false;
    details.classList.add("is-ready");
    details.addEventListener("toggle", () => {
        if (!details.open) return;
        reader.scrollTop = 0;
        reader.focus({ preventScroll: true });
        if (button.getBoundingClientRect().bottom > window.innerHeight ||
            reader.getBoundingClientRect().top < 0) {
            article.scrollIntoView({ block: "start", behavior: "instant" });
        }
    });
    function collapse() {
        details.open = false;
        summary.focus({ preventScroll: true });
        article.scrollIntoView({ block: "start", behavior: "instant" });
    }
    button.addEventListener("click", collapse);
    details.addEventListener("keydown", event => {
        if (event.key === "Escape" && details.open) collapse();
    });
});
