import {
  BreadcrumbButton,
  Button,
  Link,
  type BreadcrumbButtonProps,
  type ButtonProps,
} from "@fluentui/react-components";
import { createLink } from "@tanstack/react-router";
import { createElement, forwardRef } from "react";

type AnchorProps<P> = Omit<Extract<P, { as?: "a" }>, "as">;

// Fluent buttons render <button> unless told otherwise; a navigation must be an <a> to keep middle-click and "open in new tab".
const AnchorButton = forwardRef<HTMLAnchorElement, AnchorProps<ButtonProps>>(
  function AnchorButton(props, ref) {
    return createElement(Button, { ...props, as: "a", ref });
  },
);
const AnchorBreadcrumbButton = forwardRef<HTMLAnchorElement, AnchorProps<BreadcrumbButtonProps>>(
  function AnchorBreadcrumbButton(props, ref) {
    return createElement(BreadcrumbButton, { ...props, as: "a", ref });
  },
);

// Fluent components that navigate with the router.
export const RouterLink = createLink(Link);
export const RouterButton = createLink(AnchorButton);
export const RouterBreadcrumbButton = createLink(AnchorBreadcrumbButton);
