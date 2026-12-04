"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

export interface RoomErrorBoundaryProps {
    children: ReactNode;
    /** Hand back to the 2D home; called once */
    onError: (error: Error) => void;
}

interface State {
    failed: boolean;
}

/** R3F 9 configures the renderer asynchronously, so a context it can't create rejects instead of throwing */
const WEBGL_REJECTION = /webgl context/i;

function rejectionMessage(reason: unknown): string {
    if (reason instanceof Error) return reason.message;
    return typeof reason === "string" ? reason : "";
}

/**
 * Catches anything the room throws while rendering, and the unhandled promise rejections
 * that mean WebGL itself gave out, while mounted. Either way the room renders nothing more
 * and onError hands the visitor back to the 2D home.
 */
export class RoomErrorBoundary extends Component<RoomErrorBoundaryProps, State> {
    state: State = { failed: false };
    private reported = false;

    static getDerivedStateFromError(): State {
        return { failed: true };
    }

    componentDidMount() {
        window.addEventListener("unhandledrejection", this.onRejection);
    }

    componentWillUnmount() {
        window.removeEventListener("unhandledrejection", this.onRejection);
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error("Room crashed", error, info.componentStack);
        this.report(error);
    }

    private onRejection = (event: PromiseRejectionEvent) => {
        const message = rejectionMessage(event.reason);
        if (!WEBGL_REJECTION.test(message)) return;
        // Handled here: the visitor gets the 2D home instead of a console error
        event.preventDefault();
        this.setState({ failed: true });
        this.report(event.reason instanceof Error ? event.reason : new Error(message));
    };

    private report(error: Error) {
        if (this.reported) return;
        this.reported = true;
        this.props.onError(error);
    }

    render() {
        return this.state.failed ? null : this.props.children;
    }
}
