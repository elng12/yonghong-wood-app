package com.yonghong.timber;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(
    name = "ExportFiles",
    permissions = {
        @Permission(
            alias = "publicStorage",
            strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }
        )
    }
)
public class ExportFilesPlugin extends Plugin {

    private static final String DEFAULT_SUB_DIR = "Documents/永鸿木业/最新导出";
    private static final String XLSX_MIME =
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void saveBatchToPublicFolder(PluginCall call) {
        JSArray files = call.getArray("files");
        if (files == null || files.length() == 0) {
            JSObject ret = new JSObject();
            ret.put("savedToPublicFolder", false);
            ret.put("error", "empty_files");
            call.resolve(ret);
            return;
        }

        // Android 7~9 (API <= 28) 写公共 Documents 需动态存储权限；Android 10+ 走 MediaStore 零权限
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            if (ContextCompat.checkSelfPermission(
                getContext(),
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) != PackageManager.PERMISSION_GRANTED) {
                requestPermissionForAlias("publicStorage", call, "handleStoragePermissionResult");
                return;
            }
        }

        executeSaveBatch(call);
    }

    @PermissionCallback
    private void handleStoragePermissionResult(PluginCall call) {
        if (getPermissionState("publicStorage") == PermissionState.GRANTED) {
            executeSaveBatch(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("savedToPublicFolder", false);
            ret.put("error", "permission_denied");
            call.resolve(ret);
        }
    }

    private void executeSaveBatch(PluginCall call) {
        final String rawSubDir = call.getString("subDir", DEFAULT_SUB_DIR);
        final String subDir = normalizeSubDir(rawSubDir);
        final JSArray filesArray = call.getArray("files");

        ioExecutor.execute(() -> {
            try {
                List<FileEntry> entries = parseEntries(filesArray);
                if (entries.isEmpty()) {
                    resolveFailure(call, "no_valid_files");
                    return;
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    saveViaMediaStore(getContext(), subDir, entries);
                } else {
                    saveViaLegacyPublicDir(getContext(), subDir, entries);
                }

                JSObject ret = new JSObject();
                ret.put("savedToPublicFolder", true);
                ret.put("displayPath", subDir);
                ret.put("count", entries.size());
                call.resolve(ret);
            } catch (Throwable t) {
                resolveFailure(call, t.getMessage() != null ? t.getMessage() : "save_failed");
            }
        });
    }

    private void resolveFailure(PluginCall call, String error) {
        JSObject ret = new JSObject();
        ret.put("savedToPublicFolder", false);
        ret.put("error", error);
        call.resolve(ret);
    }

    private static class FileEntry {
        final String filename;
        final byte[] bytes;
        final String mimeType;

        FileEntry(String filename, byte[] bytes, String mimeType) {
            this.filename = filename;
            this.bytes = bytes;
            this.mimeType = mimeType;
        }
    }

    private List<FileEntry> parseEntries(JSArray arr) throws Exception {
        List<FileEntry> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.getJSONObject(i);
            String filename = obj.optString("filename", "").trim();
            String base64 = obj.optString("base64", "");
            String mime = obj.optString("mimeType", XLSX_MIME);
            if (filename.isEmpty() || base64.isEmpty()) continue;
            // 防路径穿越，只保留纯文件名
            filename = new File(filename).getName();
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            out.add(new FileEntry(filename, data, mime.isEmpty() ? XLSX_MIME : mime));
        }
        return out;
    }

    private String normalizeSubDir(String raw) {
        if (raw == null || raw.trim().isEmpty()) return DEFAULT_SUB_DIR;
        String clean = raw.trim().replace('\\', '/');
        while (clean.startsWith("/")) clean = clean.substring(1);
        while (clean.endsWith("/")) clean = clean.substring(0, clean.length() - 1);
        if (!clean.startsWith("Documents/")) {
            return DEFAULT_SUB_DIR;
        }
        return clean;
    }

    /**
     * Android 10+ (API 29+) 零权限写入 Documents/永鸿木业/最新导出：
     * 1. 通过 ContentResolver 原子清理本应用先前写入该目录的旧文件与媒体库记录（绝不留幽灵索引）；
     * 2. 通过 IS_PENDING 写入并发布本次所有文件，立即进入 MediaStore 供微信直接可见。
     */
    private void saveViaMediaStore(Context ctx, String subDir, List<FileEntry> entries) throws Exception {
        ContentResolver resolver = ctx.getContentResolver();
        Uri collection = MediaStore.Files.getContentUri("external");
        String relWithSlash = subDir + "/";

        // 1. 清理旧文件（单条失败不阻断本次写入，防卸载重装遗留异属主旧文件触发 EACCES）
        String selection = MediaStore.MediaColumns.RELATIVE_PATH + "=? OR "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=?";
        String[] selectionArgs = new String[] { relWithSlash, subDir };

        List<Uri> staleUris = new ArrayList<>();
        try (Cursor cursor = resolver.query(
            collection,
            new String[] { MediaStore.MediaColumns._ID },
            selection,
            selectionArgs,
            null
        )) {
            if (cursor != null) {
                int idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID);
                while (cursor.moveToNext()) {
                    long id = cursor.getLong(idCol);
                    staleUris.add(ContentUris.withAppendedId(collection, id));
                }
            }
        } catch (Throwable ignored) {
            // 查询旧记录异常不阻断新文件写入
        }

        for (Uri staleUri : staleUris) {
            try {
                resolver.delete(staleUri, null, null);
            } catch (Throwable ignored) {
                // 卸载重装后非本应用属主的旧条目无法删时安全跳过
            }
        }

        // 2. 依次以 IS_PENDING 原子写入本次所有文件
        List<Uri> createdUris = new ArrayList<>();
        try {
            for (FileEntry entry : entries) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, entry.filename);
                values.put(MediaStore.MediaColumns.MIME_TYPE, entry.mimeType);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, relWithSlash);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                Uri itemUri = resolver.insert(collection, values);
                if (itemUri == null) {
                    throw new IllegalStateException("MediaStore insert returned null");
                }
                createdUris.add(itemUri);

                try (OutputStream os = resolver.openOutputStream(itemUri, "w")) {
                    if (os == null) {
                        throw new IllegalStateException("Unable to open MediaStore output stream");
                    }
                    os.write(entry.bytes);
                    os.flush();
                }

                ContentValues publish = new ContentValues();
                publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(itemUri, publish, null, null);
            }
        } catch (Throwable t) {
            // 任一文件写入失败时尽力回滚半成品，避免残留损坏文件
            for (Uri u : createdUris) {
                try {
                    resolver.delete(u, null, null);
                } catch (Throwable ignored) {
                }
            }
            throw t;
        }
    }

    /** Android 7~9 (API 24~28)：写入公共 Documents 目录，同步清理旧 MediaStore 记录并等待新文件扫描回调 */
    @SuppressWarnings("deprecation")
    private void saveViaLegacyPublicDir(Context ctx, String subDir, List<FileEntry> entries) throws Exception {
        String relativeAfterDocs = subDir.startsWith("Documents/")
            ? subDir.substring("Documents/".length())
            : "永鸿木业/最新导出";
        File docsRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS);
        File targetDir = new File(docsRoot, relativeAfterDocs);
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw new IllegalStateException("无法创建公共导出目录");
        }

        ContentResolver resolver = ctx.getContentResolver();
        Uri filesUri = MediaStore.Files.getContentUri("external");

        File[] existing = targetDir.listFiles();
        if (existing != null) {
            for (File oldFile : existing) {
                if (!oldFile.isFile()) continue;
                String oldPath = oldFile.getAbsolutePath();
                //noinspection ResultOfMethodCallIgnored
                oldFile.delete();
                try {
                    resolver.delete(filesUri, MediaStore.MediaColumns.DATA + "=?", new String[] { oldPath });
                } catch (Throwable ignored) {
                }
            }
        }

        String[] newPaths = new String[entries.size()];
        String[] newMimes = new String[entries.size()];
        for (int i = 0; i < entries.size(); i++) {
            FileEntry entry = entries.get(i);
            File outFile = new File(targetDir, entry.filename);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(entry.bytes);
                fos.flush();
            }
            newPaths[i] = outFile.getAbsolutePath();
            newMimes[i] = entry.mimeType;
        }

        // 触发系统媒体库扫描并等待完成回调（最多 3 秒），让微信「手机文件」尽快刷新
        CountDownLatch latch = new CountDownLatch(newPaths.length);
        MediaScannerConnection.scanFile(ctx, newPaths, newMimes, (path, uri) -> latch.countDown());
        try {
            latch.await(3, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        ioExecutor.shutdownNow();
    }
}
