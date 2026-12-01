package com.yonghong.timber;

import android.app.Activity;
import android.content.Intent;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "NativeCamera")
public class NativeCameraPlugin extends Plugin {

    private final ExecutorService readExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean inFlight = new AtomicBoolean(false);

    @PluginMethod
    public void capture(PluginCall call) {
        if (!inFlight.compareAndSet(false, true)) {
            JSObject ret = new JSObject();
            ret.put("canceled", true);
            call.resolve(ret);
            return;
        }
        try {
            Intent intent = new Intent(getContext(), NativeCameraActivity.class);
            startActivityForResult(call, intent, "handleCaptureResult");
        } catch (Exception e) {
            inFlight.set(false);
            JSObject ret = new JSObject();
            ret.put("fallback", true);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }

    @ActivityCallback
    private void handleCaptureResult(PluginCall call, ActivityResult result) {
        inFlight.set(false);
        if (call == null) return;
        int code = result.getResultCode();
        Intent data = result.getData();

        if (code == Activity.RESULT_CANCELED) {
            JSObject ret = new JSObject();
            ret.put("canceled", true);
            call.resolve(ret);
            return;
        }

        if (code == NativeCameraActivity.RESULT_PERMISSION_DENIED) {
            JSObject ret = new JSObject();
            ret.put("permissionDenied", true);
            ret.put("error", data != null ? data.getStringExtra(NativeCameraActivity.EXTRA_ERROR) : "permission_denied");
            call.resolve(ret);
            return;
        }

        if (code == NativeCameraActivity.RESULT_FALLBACK) {
            JSObject ret = new JSObject();
            ret.put("fallback", true);
            ret.put("error", data != null ? data.getStringExtra(NativeCameraActivity.EXTRA_ERROR) : "native_camera_fallback");
            call.resolve(ret);
            return;
        }

        String path = data != null ? data.getStringExtra(NativeCameraActivity.EXTRA_IMAGE_PATH) : null;
        if (code != Activity.RESULT_OK || path == null || path.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("fallback", true);
            ret.put("error", "empty_photo_path");
            call.resolve(ret);
            return;
        }

        readExecutor.execute(() -> {
            File file = new File(path);
            try {
                byte[] bytes = readAllBytes(file);
                String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                JSObject ret = new JSObject();
                ret.put("dataUrl", "data:image/jpeg;base64," + b64);
                call.resolve(ret);
            } catch (Throwable t) {
                JSObject ret = new JSObject();
                ret.put("fallback", true);
                ret.put("error", t.getMessage());
                call.resolve(ret);
            } finally {
                if (file.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
                }
            }
        });
    }

    private byte[] readAllBytes(File file) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream((int) Math.min(file.length(), 1024 * 1024));
        byte[] buf = new byte[16384];
        try (FileInputStream fis = new FileInputStream(file)) {
            int n;
            while ((n = fis.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
        }
        return bos.toByteArray();
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        inFlight.set(false);
        readExecutor.shutdownNow();
    }
}
