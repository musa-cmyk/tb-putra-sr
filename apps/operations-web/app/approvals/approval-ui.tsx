'use client';

import type { components } from '@tbpsr/api-client';
import type { ReactNode } from 'react';
import type { MessageKey } from '../lib/i18n';

export type ApprovalListItem = components['schemas']['ApprovalListItem'];
export type ApprovalDetail = components['schemas']['ApprovalDetail'];
export type ApprovalActionRequest = components['schemas']['ApprovalActionRequest'];
export type ApprovalActionRecorded = components['schemas']['ApprovalActionRecorded'];
export type ApprovalAction = ApprovalActionRequest['action'];
export type ApprovalStatus = components['schemas']['ApprovalRequestStatus'];
export type ApprovalVisibility = 'ASSIGNED' | 'REQUESTED_BY_ME' | 'ALL_VISIBLE';

export interface ApprovalFilters {
  visibility: ApprovalVisibility;
  status: ApprovalStatus | '';
  subjectType: string;
  actionCode: string;
  requestedFrom: string;
  requestedTo: string;
}

export const initialApprovalFilters: ApprovalFilters = {
  visibility: 'ASSIGNED',
  status: '',
  subjectType: '',
  actionCode: '',
  requestedFrom: '',
  requestedTo: '',
};

export const approvalStatuses: ApprovalStatus[] = [
  'PENDING',
  'IN_REVIEW',
  'APPROVED',
  'REJECTED',
  'RETURNED',
  'CANCELLED',
  'EXPIRED',
];

export const approvalActions: ApprovalAction[] = ['APPROVE', 'REJECT', 'RETURN', 'CANCEL'];

export const statusMessageKeys: Record<ApprovalStatus, MessageKey> = {
  PENDING: 'approvalStatusPending',
  IN_REVIEW: 'approvalStatusInReview',
  APPROVED: 'approvalStatusApproved',
  REJECTED: 'approvalStatusRejected',
  RETURNED: 'approvalStatusReturned',
  CANCELLED: 'approvalStatusCancelled',
  EXPIRED: 'approvalStatusExpired',
};

export const actionMessageKeys: Record<ApprovalAction, MessageKey> = {
  APPROVE: 'approvalActionApprove',
  REJECT: 'approvalActionReject',
  RETURN: 'approvalActionReturn',
  CANCEL: 'approvalActionCancel',
};

export function buildApprovalListPath(filters: ApprovalFilters, cursor?: string): string {
  const search = new URLSearchParams({ visibility: filters.visibility, limit: '25' });
  if (filters.status) search.append('status', filters.status);
  if (filters.subjectType.trim()) search.set('subject_type', filters.subjectType.trim());
  if (filters.actionCode.trim()) search.set('action_code', filters.actionCode.trim());
  if (filters.requestedFrom)
    search.set('requested_from', new Date(filters.requestedFrom).toISOString());
  if (filters.requestedTo) search.set('requested_to', new Date(filters.requestedTo).toISOString());
  if (cursor) search.set('cursor', cursor);
  return `/api/v1/approval-requests?${search.toString()}`;
}

export function hasActiveApprovalFilters(filters: ApprovalFilters): boolean {
  return Boolean(
    filters.status ||
    filters.subjectType.trim() ||
    filters.actionCode.trim() ||
    filters.requestedFrom ||
    filters.requestedTo,
  );
}

function displayKey(value: string): string {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function SafeValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span>—</span>;
  if (typeof value === 'boolean') return <span>{value ? 'true' : 'false'}</span>;
  if (typeof value === 'string' || typeof value === 'number') return <span>{String(value)}</span>;
  if (Array.isArray(value)) {
    return (
      <ul className="safe-value-list">
        {(value as unknown[]).map((item, index) => (
          <li key={index}>
            <SafeValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === 'object') return <SafeData data={value as Record<string, unknown>} nested />;
  return <span>—</span>;
}

export function SafeData({
  data,
  empty,
  nested = false,
}: {
  data: Record<string, unknown>;
  empty?: ReactNode;
  nested?: boolean;
}) {
  const entries = Object.entries(data);
  if (entries.length === 0) return <>{empty ?? '—'}</>;
  return (
    <dl className={nested ? 'safe-data safe-data-nested' : 'safe-data'}>
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt>{displayKey(key)}</dt>
          <dd>
            <SafeValue value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
