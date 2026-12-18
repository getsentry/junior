export const SPLIT_VIEWPORT_QUERY = "(horizontal-viewport-segments: 2)";

const SPLIT_VIEWPORT_ATTRIBUTE = "data-split-viewport";

export const SPLIT_VIEWPORT_SCRIPT = `(function () {
  var media = window.matchMedia(${JSON.stringify(SPLIT_VIEWPORT_QUERY)});
  function apply() {
    document.documentElement.toggleAttribute(${JSON.stringify(SPLIT_VIEWPORT_ATTRIBUTE)}, media.matches);
  }
  apply();
  media.addEventListener("change", apply);
})();`;
