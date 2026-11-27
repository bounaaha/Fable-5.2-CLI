import React from 'react';
import { Box, Static, Text, useApp, useInput, useWindowSize } from 'ink';
import type { Session, SessionStatus } from '../core/session.js';
import type { ToolStartEvent } from '../core/agent.js';
import type { PermissionRequest, PermissionAnswer } from '../security/permissions.js';
import type { CommandRegistry, CommandUI } from '../commands/index.js';
import type { PlanStep } from '../tools/types.js';
import { ThemeProvider, THEMES, useTheme, symbols } from './theme.js';
import { Welcome } from './Welcome.js';
import { ItemView, type TranscriptItem } from './Transcript.js';
import { PromptInput } from './Input.js';
import { PermissionPrompt } from './Permission.js';
import { ModelPicker } from './ModelPicker.js';
import { PlanPanel } from './Plan.js';
import { StatusBar } from './StatusBar.js';
import { Markdown } from './Markdown.js';
import { useElapsedSeconds, useSpinner } from './useSpinner.js';
import { formatMoney, truncate } from '../utils/text.js';

export interface AppProps {
  session: Session;
  commands: CommandRegistry;
  noAnimation?: boolean;
}

interface PendingPermission {
  request: PermissionRequest;
  resolve: (answer: PermissionAnswer) => void;
}

export function App({ session, commands, noAnimation = false }: AppProps): React.ReactElement {
  const theme = THEMES[session.config.theme] ?? THEMES.orange;
  return (
    <ThemeProvider theme={theme}>
      <AppBody session={session} commands={commands} noAnimation={noAnimation} />
    </ThemeProvider>
  );
}

function AppBody({ session, commands, noAnimation }: AppProps): React.ReactElement {
  const theme = useTheme();
  const { exit } = useApp();
  const { columns } = useWindowSize();
  const width = Math.max(40, columns || 90);

  const [completed, setCompleted] = React.useState<TranscriptItem[]>([]);
  const [staticKey, setStaticKey] = React.useState(0);
  const [input, setInput] = React.useState('');
  const [history, setHistory] = React.useState<string[]>(() =>
    session.messages
      .filter((message) => message.role === 'user' && !message.content?.startsWith('# Earlier conversation summary'))
      .map((message) => message.content ?? '')
      .filter(Boolean)
      .slice(-50),
  );
  const [streamText, setStreamText] = React.useState('');
  const [streaming, setStreaming] = React.useState(false);
  const [streamLabel, setStreamLabel] = React.useState<string | undefined>();
  const [liveTool, setLiveTool] = React.useState<ToolStartEvent | null>(null);
  const [permission, setPermission] = React.useState<PendingPermission | null>(null);
  const [modelPicker, setModelPicker] = React.useState<{ profiles: any[]; selected: number } | null>(null);
  const [status, setStatus] = React.useState<SessionStatus>(session.status);
  const [statusDetail, setStatusDetail] = React.useState<string | undefined>();
  const [plan, setPlan] = React.useState<PlanStep[]>(session.plan);
  const [stats, setStats] = React.useState(() => ({
    cost: formatMoney(session.usage.cost(session.config)),
    percent: session.contextUsage().percent,
  }));
  const [welcomeLive, setWelcomeLive] = React.useState(false);
  const [reveal, setReveal] = React.useState(noAnimation ? undefined : 0);
  const [exitHint, setExitHint] = React.useState(false);

  const counter = React.useRef(0);
  const pendingText = React.useRef('');
  const streamAccum = React.useRef('');
  const flushTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const welcomeCommitted = React.useRef(false);
  const lastCtrlC = React.useRef(0);
  const exitHintTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const exiting = React.useRef(false);
  const restored = React.useRef(session.messageCount());

  const nextId = (): string => `item_${Date.now()}_${counter.current++}`;
  const pushItem = React.useCallback((item: TranscriptItem) => {
    setCompleted((previous) => [...previous, item]);
  }, []);

  const refreshStats = React.useCallback(() => {
    setStats({
      cost: formatMoney(session.usage.cost(session.config)),
      percent: session.contextUsage().percent,
    });
  }, [session]);

  const clearScreen = React.useCallback(() => {
    process.stdout.write('\u001B[2J\u001B[3J\u001B[H');
    setCompleted([]);
    setStaticKey((key) => key + 1);
  }, []);

  const commitWelcome = React.useCallback(() => {
    if (welcomeCommitted.current) return;
    welcomeCommitted.current = true;
    setWelcomeLive(false);
    setReveal(undefined);
    const id = nextId();
    const props = {
      model: session.config.model,
      cwd: session.cwd,
      permissionMode: session.broker.mode,
      recent: session.recentActivity(),
      apiConfigured: Boolean(session.provider),
      stack: session.stack,
      compact: width < 100,
    };
    const restoredCount = restored.current;
    restored.current = 0;
    setCompleted((previous) => {
      if (previous.some((item) => item.kind === 'welcome')) return previous;
      return [{ kind: 'welcome', id, props }, ...previous];
    });
    if (restoredCount > 0) {
      pushItem({
        kind: 'notice',
        id: nextId(),
        level: 'info',
        text: `Restored ${restoredCount} messages from your previous session in this directory. FABLE remembers them; /clear starts fresh.`,
      });
    }
  }, [pushItem, session, width]);

  // Intro: commit the welcome screen once, without animation (avoids duplicate renders).
  React.useEffect(() => {
    if (welcomeCommitted.current) return;
    commitWelcome();
  }, [commitWelcome]);

  const flushStream = React.useCallback(() => {
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const pending = pendingText.current;
    pendingText.current = '';
    if (pending) setStreamText((current) => current + pending);
  }, []);

  // Session event wiring.
  React.useEffect(() => {
    const offs: Array<() => void> = [];

    offs.push(
      session.events.on('assistant-start', (info) => {
        pendingText.current = '';
        streamAccum.current = '';
        setStreamText('');
        setStreaming(true);
        setStreamLabel(info.label);
      }),
    );

    offs.push(
      session.events.on('text-delta', (delta) => {
        streamAccum.current += delta;
        pendingText.current += delta;
        if (!flushTimer.current) {
          flushTimer.current = setTimeout(() => {
            flushTimer.current = null;
            const pending = pendingText.current;
            pendingText.current = '';
            if (pending) setStreamText((current) => current + pending);
          }, 45);
        }
      }),
    );

    offs.push(
      session.events.on('assistant-end', (info) => {
        flushStream();
        const text = info.text || streamAccum.current;
        setStreaming(false);
        setStreamText('');
        setStreamLabel(undefined);
        streamAccum.current = '';
        if (text.trim()) {
          pushItem({
            kind: 'assistant',
            id: nextId(),
            text: text.trim(),
            ...(info.label ? { label: info.label } : {}),
            ...(info.aborted ? { aborted: true } : {}),
          });
        }
        refreshStats();
      }),
    );

    offs.push(
      session.events.on('tool-start', (event) => {
        setLiveTool(event);
      }),
    );

    offs.push(
      session.events.on('tool-end', (event) => {
        setLiveTool(null);
        pushItem({ kind: 'tool', id: nextId(), event });
      }),
    );

    offs.push(
      session.events.on('notice', (notice) => {
        pushItem({ kind: 'notice', id: nextId(), text: notice.text, level: notice.level });
        refreshStats();
      }),
    );

    offs.push(
      session.events.on('plan', (steps) => {
        setPlan(steps);
      }),
    );

    offs.push(
      session.events.on('model-picker', (profiles) => {
        const current = profiles.findIndex((p) => p.id === session.profile.id);
        setModelPicker({ profiles, selected: current >= 0 ? current : 0 });
      }),
    );

    offs.push(
      session.events.on('status', (next, detail) => {
        setStatus(next);
        setStatusDetail(detail);
        if (next === 'idle') setLiveTool(null);
      }),
    );

    offs.push(
      session.events.on('usage', () => {
        refreshStats();
      }),
    );

    session.setPermissionHandler(
      (request) =>
        new Promise<PermissionAnswer>((resolve) => {
          setPermission({ request, resolve });
          session.setStatus('waiting');
        }),
    );

    return () => {
      for (const off of offs) off();
      session.setPermissionHandler(undefined);
    };
  }, [flushStream, pushItem, refreshStats, session]);

  const exitApp = React.useCallback(async () => {
    if (exiting.current) return;
    exiting.current = true;
    await session.dispose();
    exit();
    setTimeout(() => {
      process.stdout.write('\nFABLE 5.2 · session saved. See you.\n');
    }, 30);
  }, [exit, session]);

  const ui = React.useMemo<CommandUI>(
    () => ({
      clearTranscript: () => {
        clearScreen();
        setStaticKey((key) => key + 1);
        setCompleted([]);
        setStreamText('');
        setStreaming(false);
        setLiveTool(null);
        setPlan([]);
      },
      exit: () => {
        void exitApp();
      },
      setInput: (value: string) => setInput(value),
    }),
    [clearScreen, exitApp],
  );

  const submit = React.useCallback(async () => {
    const text = input.trim();
    if (!text) return;
    commitWelcome();
    setInput('');
    setHistory((previous) => (previous[previous.length - 1] === text ? previous : [...previous, text]));
    if (text.startsWith('/')) {
      pushItem({ kind: 'user', id: nextId(), text, command: true });
      await commands.execute(text, session, ui);
      refreshStats();
      return;
    }
    pushItem({ kind: 'user', id: nextId(), text });
    void session.send(text);
  }, [commands, commitWelcome, input, pushItem, refreshStats, session, ui]);

  const decidePermission = React.useCallback(
    (allow: boolean, remember: boolean) => {
      setPermission((current) => {
        if (current) {
          current.resolve({ allow, remember });
        }
        return null;
      });
      session.setStatus(session.isBusy ? 'thinking' : 'idle');
    },
    [session],
  );

  // Global keys.
  useInput((inputKey, key) => {
    if (modelPicker) {
      if (key.upArrow) {
        setModelPicker((current) =>
          current ? { ...current, selected: (current.selected - 1 + current.profiles.length) % current.profiles.length } : current,
        );
        return;
      }
      if (key.downArrow) {
        setModelPicker((current) =>
          current ? { ...current, selected: (current.selected + 1) % current.profiles.length } : current,
        );
        return;
      }
      if (key.escape) {
        setModelPicker(null);
        return;
      }
      if (key.return) {
        setModelPicker((current) => {
          if (current) {
            const profile = current.profiles[current.selected];
            if (profile) session.setProfile(profile.id);
          }
          return null;
        });
        return;
      }
      return;
    }
    if (key.ctrl && inputKey === 'c') {
      if (permission) return; // PermissionPrompt handles it.
      if (session.isBusy) {
        session.abort();
        return;
      }
      const now = Date.now();
      if (now - lastCtrlC.current < 2000) {
        void exitApp();
      } else {
        lastCtrlC.current = now;
        setExitHint(true);
        if (exitHintTimer.current) clearTimeout(exitHintTimer.current);
        exitHintTimer.current = setTimeout(() => setExitHint(false), 2200);
      }
      return;
    }
    if (key.ctrl && inputKey === 'd') {
      if (!session.isBusy) void exitApp();
      return;
    }
    if (key.ctrl && inputKey === 'l') {
      clearScreen();
      return;
    }
  });

  const busy = session.isBusy || status === 'thinking' || status === 'streaming' || status === 'tool' || status === 'waiting';
  const disabled = busy || Boolean(permission) || Boolean(modelPicker);
  const placeholder = completed.length > 1 ? 'Ask FABLE to build, fix, or explain…' : 'What would you like to build today?';
  const suggestions = React.useMemo(
    () => commands.list().map((command) => ({ name: command.name, description: command.description })),
    [commands],
  );

  return (
    <Box flexDirection="column">
      <Static key={staticKey} items={completed}>
        {(item) => <ItemView key={item.id} item={item} />}
      </Static>

      <Box flexDirection="column">
        {welcomeLive ? (
          <Welcome
            model={session.config.model}
            cwd={session.cwd}
            permissionMode={session.broker.mode}
            recent={session.recentActivity()}
            apiConfigured={Boolean(session.provider)}
            stack={session.stack}
            compact={width < 100}
            reveal={reveal}
          />
        ) : null}

        {streaming ? <LiveAssistant text={streamText} label={streamLabel} /> : null}
        {liveTool && !streaming ? <LiveToolView key={liveTool.id} event={liveTool} /> : null}

        {permission ? (
          <PermissionPrompt request={permission.request} onDecision={decidePermission} />
        ) : null}

        {modelPicker ? (
          <ModelPicker
            profiles={modelPicker.profiles}
            selected={modelPicker.selected}
            onSelect={(profile) => {
              session.setProfile(profile.id);
              setModelPicker(null);
            }}
            onCancel={() => setModelPicker(null)}
          />
        ) : null}

        {plan.length > 0 && !permission && !modelPicker ? <PlanPanel steps={plan} width={width} /> : null}

        <Box marginTop={1}>
          <Text color={theme.border}>{'─'.repeat(Math.max(10, width - 1))}</Text>
        </Box>

        <PromptInput
          value={input}
          onChange={setInput}
          onSubmit={() => {
            void submit();
          }}
          disabled={disabled}
          placeholder={disabled ? 'FABLE is working · Ctrl+C to stop' : placeholder}
          history={history}
          commands={suggestions}
          width={width}
          onAbort={() => {
            if (session.isBusy) session.abort();
            else setInput('');
          }}
        />

        {exitHint ? (
          <Text color={theme.yellow}>Press Ctrl+C again to exit, or keep working.</Text>
        ) : null}

        <StatusBar
          mode={session.broker.mode}
          model={session.config.model}
          contextPercent={stats.percent}
          cost={stats.cost}
          cwd={session.cwd}
          status={status}
          detail={statusDetail}
          width={width}
          apiConfigured={Boolean(session.provider)}
        />
      </Box>
    </Box>
  );
}

function LiveAssistant({ text, label }: { text: string; label?: string }): React.ReactElement {
  const theme = useTheme();
  const spinner = useSpinner(true);
  return (
    <Box flexDirection="column" marginTop={1}>
      {label ? (
        <Text color={theme.accentDim} bold>
          {symbols.diamond} {label}
        </Text>
      ) : null}
      {text ? <Markdown text={text} /> : null}
      <Box>
        <Text color={theme.accent}>{spinner} </Text>
        <Text color={theme.faint}>{text ? 'streaming…' : 'thinking…'}</Text>
      </Box>
    </Box>
  );
}

function LiveToolView({ event }: { event: ToolStartEvent }): React.ReactElement {
  const theme = useTheme();
  const spinner = useSpinner(true);
  const elapsed = useElapsedSeconds(true);
  return (
    <Box marginTop={1}>
      <Text color={theme.accent}>{spinner} </Text>
      <Text color={theme.dim} wrap="truncate-end">
        {event.summary}
        {event.risk === 'dangerous' ? '  (dangerous)' : ''}
      </Text>
      <Text color={theme.faint}>  {elapsed}s</Text>
    </Box>
  );
}
