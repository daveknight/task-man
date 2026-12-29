import { assigneeOf, type Task } from '@app/core';
import { useState } from 'react';
import { Icon } from '@/components/icon';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useSnapshot } from '@/data/board-data';
import { useOnline } from '@/lib/online';
import { useBoardActions } from './board-actions';

/** Assign a household member. Assigning shares the task and puts it on that person's board when they have a login. */
export function AssigneeField({ task }: { task: Task }) {
  const actions = useBoardActions();
  const online = useOnline();
  const snapshot = useSnapshot().data;
  const members = snapshot?.household.members ?? [];
  const current = assigneeOf(task, members);
  const locked = !!task.deletedAt || !online || !actions;
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');

  const label = current?.displayName ?? 'No assignee';

  const row = (
    <div className="flex min-h-row items-center gap-row-gap px-row-x">
      <Icon name="assignee" className="size-icon shrink-0 text-muted-foreground" />
      <span className="optical-center flex-1 text-body">Assignee</span>
      <span className="optical-center text-body text-muted-foreground" data-slot="assignee-value">
        {label}
      </span>
    </div>
  );

  if (locked) return <div data-field="Assignee">{row}</div>;

  return (
    <div data-field="Assignee">
      <DropdownMenu>
        <DropdownMenuTrigger className="w-full text-left outline-none hover:bg-muted focus-visible:bg-muted">{row}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onClick={() => void actions?.assign(task, null)}>No assignee</DropdownMenuItem>
          {members.map((member) => (
            <DropdownMenuItem key={member.id} onClick={() => void actions?.assign(task, member.id)}>
              {member.displayName}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            onClick={(event) => {
              event.preventDefault();
              setAdding(true);
            }}
          >
            Add a name
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {adding && (
        <form
          className="flex gap-2 px-row-x py-2"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = name.trim();
            if (!trimmed) return;
            void actions?.addKid(trimmed).then(() => {
              setName('');
              setAdding(false);
            });
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" placeholder="Name" className="h-8" autoFocus />
          <Button type="submit" size="sm">
            Add
          </Button>
        </form>
      )}
    </div>
  );
}
