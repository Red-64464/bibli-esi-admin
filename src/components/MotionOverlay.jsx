import PropTypes from "prop-types";
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { backdropMotion } from "../lib/motion";

const MotionOverlay = forwardRef(function MotionOverlay({ children, ...props }, ref) {
  const isPresent = useIsPresent();
  const root = useRef(null);
  useImperativeHandle(ref, () => root.current, []);
  useLayoutEffect(() => {
    const node = root.current;
    if (!isPresent || !node) return;
    const previouslyFocused = document.activeElement;
    const selector = "a[href], button, input, select, textarea, [tabindex]";
    const candidates = () => [...node.querySelectorAll(selector)].filter(element =>
      element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") &&
      element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
    const isTop = () => [...document.querySelectorAll("[data-motion-overlay]:not([aria-hidden])")].at(-1) === node;
    const focusStart = () => (candidates()[0] || node).focus({ preventScroll: true });
    const onKey = event => {
      if (!isTop() || event.defaultPrevented || event.key !== "Tab") return;
      const controls = candidates();
      const last = controls.at(-1), first = controls[0];
      if (!first || !controls.includes(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey && last ? last : first || node).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocus = event => {
      if (isTop() && !node.contains(event.target)) focusStart();
    };
    // Le premier appui sur Échap doit atteindre le dialogue, même avant la première image.
    if (isTop() && !node.contains(document.activeElement)) focusStart();
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
      if (previouslyFocused?.isConnected && !previouslyFocused.closest("[inert]")) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [isPresent]);

  return createPortal(
    <m.div
      {...props}
      {...backdropMotion}
      ref={root}
      tabIndex={-1}
      aria-hidden={isPresent ? undefined : true}
      onClick={isPresent ? props.onClick : undefined}
      data-motion-overlay=""
    >
      {/* Le fond retient le second clic durant la sortie. Les commandes intérieures sont inactives. */}
      <div className="contents" inert={isPresent ? undefined : ""}>{children}</div>
    </m.div>,
    document.body,
  );
});

export default MotionOverlay;

if (import.meta.env.DEV) {
  MotionOverlay.propTypes = { children: PropTypes.node.isRequired, onClick: PropTypes.func };
}
