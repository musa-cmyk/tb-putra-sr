'use client';

import { useIsFetching } from '@tanstack/react-query';

/** A thin blue line at the very top while the page is reading data. Short reads never show it. */
export function LoadingBar() {
  return useIsFetching() ? <div className="load-bar" aria-hidden="true" /> : null;
}
