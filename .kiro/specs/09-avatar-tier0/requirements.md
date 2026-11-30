# Requirements Document

## Introduction

The Tier 0 avatar is a cute, non-human SVG mascot whose mouth follows whatever audio the app plays. It makes prompts and reminders friendlier for elderly users. It is decoration: it must be tiny, lazy-loaded, optional, and unable to break audio, safety routing or approval.

## Glossary

- **Mascot**: the inline SVG character and its state machine in `apps/web/src/avatar`.
- **Viseme**: a mouth shape. The Mascot uses six: rest, open (A), wide (E), round (O), narrow (U/W) and closed (M/B/P).

## Requirements

### Requirement 1: Character and states

**User Story:** As an elderly patient, I want a friendly character that shows what the app is doing, so that I feel guided rather than tested.

#### Acceptance Criteria

1. THE Mascot SHALL be an original, non-human, non-photoreal SVG character with no face of a real person and no cloned voice.
2. THE Mascot SHALL have the states idle, listening, thinking, speaking and offline, each recognisable without text.
3. THE Mascot SHALL blink at random intervals between 2 and 6 seconds while idle or listening.

### Requirement 2: Audio-driven lip sync

**User Story:** As a patient, I want the mascot's mouth to move with the voice, so that it feels like it is talking to me.

#### Acceptance Criteria

1. WHILE an app audio element plays, THE Mascot SHALL map viseme output from `@met4citizen/headaudio`, fed through Web Audio from that element, to its six mouth shapes.
2. IF HeadAudio fails to load or initialise, THEN THE Mascot SHALL fall back to an amplitude-driven open or closed mouth.
3. THE Mascot SHALL never delay, pause or alter the audio it follows.

### Requirement 3: Isolation and failure handling

**User Story:** As Salik, I want the avatar to fail harmlessly, so that decoration can never block care.

#### Acceptance Criteria

1. THE Mascot SHALL load as a separate lazy chunk of 30 KB gzip or less, and the screens around it SHALL render before it loads.
2. THE Mascot SHALL run inside an error boundary. IF it throws, THEN THE screen SHALL continue without it.
3. THE emergency screen SHALL NOT render the Mascot.
4. THE user SHALL be able to turn the avatar off in settings. The setting SHALL persist, and no avatar code SHALL load while it is off.

### Requirement 4: Performance and motion

**User Story:** As a patient on a 2 GB phone, I want the character not to slow the app, so that recording stays smooth.

#### Acceptance Criteria

1. THE Mascot SHALL animate at no more than 30 frames per second and SHALL stop animating while the page is hidden.
2. WHEN the user prefers reduced motion, THE Mascot SHALL show a static face with a subtle speaking indicator instead of moving parts.
3. THE Mascot SHALL be `aria-hidden` and SHALL never flash more than three times per second.
