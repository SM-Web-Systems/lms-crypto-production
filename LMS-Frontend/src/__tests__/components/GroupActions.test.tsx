import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GroupActions } from '../../components/GroupActions';

describe('GroupActions', () => {
  it('renames a team and reports the change', async () => {
    const onRename = vi.fn().mockResolvedValue(undefined);
    const onChanged = vi.fn();
    render(<GroupActions kind="team" name="Sales" onRename={onRename} onDelete={vi.fn()} onChanged={onChanged} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename Sales' }));
    const input = screen.getByLabelText('New team name');
    await userEvent.clear(input);
    await userEvent.type(input, 'Sales EMEA');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onRename).toHaveBeenCalledWith('Sales EMEA');
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows a rename error and keeps the form open', async () => {
    const onRename = vi.fn().mockRejectedValue(new Error('Not your team'));
    render(<GroupActions kind="team" name="Sales" onRename={onRename} onDelete={vi.fn()} onChanged={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Rename Sales' }));
    await userEvent.type(screen.getByLabelText('New team name'), ' 2');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('New team name')).toBeInTheDocument();
  });

  it('asks before deleting a class, and deletes only after confirming', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onChanged = vi.fn();
    render(<GroupActions kind="class" name="Maths" onRename={vi.fn()} onDelete={onDelete} onChanged={onChanged} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete Maths' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(onDelete).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete class' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalled();
  });

  it('does nothing when the delete is cancelled', async () => {
    const onDelete = vi.fn();
    render(<GroupActions kind="class" name="Maths" onRename={vi.fn()} onDelete={onDelete} onChanged={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete Maths' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(onDelete).not.toHaveBeenCalled();
  });
});
