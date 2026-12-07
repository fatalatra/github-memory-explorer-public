export interface StartupRefreshOptions {
  readonly initialLoad: Promise<unknown>;
  readonly startRefresh: () => void;
  readonly isActive?: () => boolean;
  readonly onInitialLoadFailure?: () => void;
}

export function runStartupRefresh(options: StartupRefreshOptions): Promise<void> {
  return options.initialLoad
    .catch(() => {
      options.onInitialLoadFailure?.();
      return undefined;
    })
    .then(() => {
      if (options.isActive?.() === false) return;
      options.startRefresh();
    });
}
