import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AvatarStack, stackSlots, type AvatarStackMember } from './AvatarStack';

afterEach(cleanup);

const people = (n: number): AvatarStackMember[] => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, name: `Person ${i}`, kind: 'user' as const }));

describe('stackSlots', () => {
  it('shows everyone who fits', () => {
    expect(stackSlots([1, 2], 3)).toEqual({ faces: [1, 2], more: 0 });
    expect(stackSlots([1, 2, 3], 3)).toEqual({ faces: [1, 2, 3], more: 0 });
  });

  it('turns the last slot into "+N" past the limit', () => {
    expect(stackSlots([1, 2, 3, 4], 3)).toEqual({ faces: [1, 2], more: 2 });
    expect(stackSlots([1, 2, 3, 4, 5, 6, 7], 3)).toEqual({ faces: [1, 2], more: 5 });
  });
});

describe('AvatarStack', () => {
  it('stacks two or three faces with no counter', () => {
    const { container } = render(<AvatarStack members={people(3)} />);
    expect(container.querySelectorAll('[data-stack-face]')).toHaveLength(3);
    expect(container.querySelector('[data-stack-more]')).toBeNull();
  });

  it('shows two faces and "+N" for a bigger group', () => {
    const { container } = render(<AvatarStack members={people(5)} />);
    expect(container.querySelectorAll('[data-stack-face]')).toHaveLength(2);
    const more = container.querySelector('[data-stack-more]');
    expect(more?.textContent).toBe('+3');
    expect(more?.getAttribute('title')).toBe('i jeszcze 3');
  });

  it('mixes people (round photo) and agents (bee on a rounded tile)', () => {
    const { container } = render(
      <AvatarStack
        members={[
          { id: 'u1', name: 'Ann Lee', kind: 'user', src: 'https://lh3.test/ann.jpg' },
          { id: 'a1', name: 'Reviewer', kind: 'agent', slug: 'code-reviewer' },
        ]}
      />,
    );
    const faces = container.querySelectorAll('[data-stack-face]');
    expect(faces[0]?.className).toContain('rounded-full');
    expect(faces[0]?.querySelector('img')?.getAttribute('src')).toBe('https://lh3.test/ann.jpg');
    expect(faces[1]?.className).toContain('rounded-[6px]');
    expect(faces[1]?.querySelector('[data-agent-bee]')).toBeTruthy();
    expect(faces[1]?.querySelector('img')).toBeNull();
  });

  it('packs a cluster into the 32 px face slot, three slots at most', () => {
    const { container } = render(<AvatarStack members={people(4)} layout="cluster" max={5} />);
    const stack = container.querySelector('[data-avatar-stack="cluster"]');
    expect(stack?.className).toContain('size-8');
    expect(container.querySelectorAll('[data-stack-face]')).toHaveLength(2);
    expect(container.querySelector('[data-stack-more]')?.textContent).toBe('+2');
  });

  it('is decorative unless it gets a label', () => {
    const { container, rerender } = render(<AvatarStack members={people(2)} />);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    rerender(<AvatarStack members={people(2)} label="Person 0, Person 1" />);
    expect(container.firstElementChild?.getAttribute('role')).toBe('img');
    expect(container.firstElementChild?.getAttribute('aria-label')).toBe('Person 0, Person 1');
  });
});
