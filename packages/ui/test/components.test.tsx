// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Field, Notice, StatusBadge } from '../src/index.js';

describe('shared accessible UI primitives', () => {
  it('associates field errors without relying on color', () => {
    render(<Field id="username" label="Username" error="Required" />);
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
  });

  it('exposes semantic notice and text status', () => {
    render(
      <>
        <Notice kind="success">Saved</Notice>
        <StatusBadge>ACTIVE</StatusBadge>
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(screen.getByText(/ACTIVE/)).toBeVisible();
  });
});
