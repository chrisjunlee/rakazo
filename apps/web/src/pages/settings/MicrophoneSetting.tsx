import { OptionSelect } from "@rakazo/ui-web";
import { useEffect, useId, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { microphonePreference } from "../../lib/voice-notes/microphone-preference";
import { microphoneConstraints } from "../../lib/voice-notes/recorder";

const AUTOMATIC = "auto";

/** Which microphone voice notes use: automatic, or one picked from the device list. */
export function MicrophoneSetting() {
  const id = useId();
  const chosen = microphonePreference.use();
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const media = navigator.mediaDevices;
        if (!media?.enumerateDevices) return;
        let list = await media.enumerateDevices();
        const unnamed = list.some((device) => device.kind === "audioinput" && !device.label);
        const allowed =
          (await navigator.permissions?.query({ name: "microphone" as PermissionName }).then(
            (status) => status.state === "granted",
            () => false,
          )) === true;
        if (unnamed && !allowed && alive) setProblem("Allow the microphone to see the list.");
        if (unnamed && allowed) {
          const stream = await media.getUserMedia({ audio: microphoneConstraints() });
          for (const track of stream.getTracks()) track.stop();
          list = await media.enumerateDevices();
        }
        if (alive) setInputs(list.filter((device) => device.kind === "audioinput"));
      } catch {
        if (alive) setProblem("Allow the microphone to see the list.");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const known = inputs.some((device) => device.deviceId === chosen);
  return (
    <SettingsGroup data-testid="microphone-setting">
      <SettingsRow
        label={<label htmlFor={id}>Voice notes microphone</label>}
        control={
          <OptionSelect
            id={id}
            className="w-56"
            value={chosen && known ? chosen : AUTOMATIC}
            options={[
              { value: AUTOMATIC, label: "Automatic" },
              ...inputs.map((device, index) => ({
                value: device.deviceId,
                label: device.label || `Microphone ${index + 1}`,
              })),
            ]}
            onValueChange={(next) => microphonePreference.set(next === AUTOMATIC ? "" : next)}
          />
        }
      >
        <p className="mt-1 text-body-sm text-muted-foreground">
          {problem ??
            "Automatic uses your default microphone. If a voice note sounds muffled, pick your built-in microphone."}
        </p>
      </SettingsRow>
    </SettingsGroup>
  );
}
