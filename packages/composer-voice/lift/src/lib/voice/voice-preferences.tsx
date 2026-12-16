// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { SpeechPipeline, VoiceMode } from './audio-session';
import {
  DEFAULT_SPEECH_PIPELINE,
  loadSpeechPipelineCatalog,
} from './speech-pipeline-catalog';
import {
  VOICE_MODE_STORAGE_KEY,
  loadVoiceModePreference,
} from './voice-mode-storage';

const SPEECH_PIPELINE_STORAGE_KEY = 'switchboard:speech-pipeline';

type VoicePreferences = {
  voiceMode: VoiceMode;
  setVoiceMode: (mode: VoiceMode) => void;
  speechPipeline: SpeechPipeline;
  setSpeechPipeline: (pipeline: SpeechPipeline) => void;
  prepareForEnrollment: () => void;
  registerEnrollmentPreparation: (prepare: () => void) => () => void;
};

const VoicePreferencesContext = createContext<VoicePreferences | null>(null);

function loadVoiceMode(): VoiceMode {
  if (typeof window === 'undefined') return 'conversation';
  try {
    return loadVoiceModePreference(window.localStorage);
  } catch {
    return 'conversation';
  }
}

function loadSpeechPipeline(): SpeechPipeline {
  if (typeof window === 'undefined') return DEFAULT_SPEECH_PIPELINE;
  try {
    const stored = window.localStorage.getItem(SPEECH_PIPELINE_STORAGE_KEY);
    if (stored) return stored;
  } catch {
    // Privacy mode may reject storage; retain the unchanged current pipeline.
  }
  return DEFAULT_SPEECH_PIPELINE;
}

/** One preference owner for the full Settings page, dock projection, and live VM. */
export function VoicePreferencesProvider({ children }: { children: ReactNode }) {
  // Keep the server and first client render identical; browser preferences
  // hydrate immediately after mount without risking a settings mismatch.
  const [voiceMode, setVoiceModeState] = useState<VoiceMode>('conversation');
  const [speechPipeline, setSpeechPipelineState] = useState<SpeechPipeline>(DEFAULT_SPEECH_PIPELINE);
  const enrollmentPreparationRef = useRef<(() => void) | null>(null);

  const setVoiceMode = useCallback((mode: VoiceMode) => {
    try {
      window.localStorage.setItem(VOICE_MODE_STORAGE_KEY, mode);
    } catch {
      // Privacy mode may reject storage; the in-memory preference still works.
    }
    setVoiceModeState(mode);
  }, []);

  const setSpeechPipeline = useCallback((pipeline: SpeechPipeline) => {
    try {
      window.localStorage.setItem(SPEECH_PIPELINE_STORAGE_KEY, pipeline);
    } catch {
      // Privacy mode may reject storage; the in-memory preference still works.
    }
    setSpeechPipelineState(pipeline);
  }, []);

  const prepareForEnrollment = useCallback(() => {
    enrollmentPreparationRef.current?.();
  }, []);

  const registerEnrollmentPreparation = useCallback((prepare: () => void) => {
    enrollmentPreparationRef.current = prepare;
    return () => {
      if (enrollmentPreparationRef.current === prepare) enrollmentPreparationRef.current = null;
    };
  }, []);

  useEffect(() => {
    setVoiceModeState(loadVoiceMode());
    const storedPipeline = loadSpeechPipeline();
    setSpeechPipelineState(storedPipeline);
    void loadSpeechPipelineCatalog().then((catalog) => {
      if (!catalog.some((item) => item.id === storedPipeline)) {
        window.localStorage.removeItem(SPEECH_PIPELINE_STORAGE_KEY);
        setSpeechPipelineState(DEFAULT_SPEECH_PIPELINE);
      }
    });
    const sync = (event: StorageEvent) => {
      if (event.key === VOICE_MODE_STORAGE_KEY) setVoiceModeState(loadVoiceMode());
      if (event.key === SPEECH_PIPELINE_STORAGE_KEY) setSpeechPipelineState(loadSpeechPipeline());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const value = useMemo(
    () => ({
      voiceMode,
      setVoiceMode,
      speechPipeline,
      setSpeechPipeline,
      prepareForEnrollment,
      registerEnrollmentPreparation,
    }),
    [
      prepareForEnrollment,
      registerEnrollmentPreparation,
      setVoiceMode,
      setSpeechPipeline,
      speechPipeline,
      voiceMode,
    ],
  );
  return <VoicePreferencesContext.Provider value={value}>{children}</VoicePreferencesContext.Provider>;
}

export function useVoicePreferences(): VoicePreferences {
  const preferences = useContext(VoicePreferencesContext);
  if (!preferences) throw new Error('useVoicePreferences must be used inside VoicePreferencesProvider.');
  return preferences;
}
