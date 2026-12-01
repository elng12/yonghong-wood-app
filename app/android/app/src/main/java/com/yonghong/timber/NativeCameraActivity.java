package com.yonghong.timber;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.FocusMeteringAction;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.MeteringPoint;
import androidx.camera.core.Preview;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.exifinterface.media.ExifInterface;

import com.google.common.util.concurrent.ListenableFuture;

import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * 永鸿木业极简单手底部拍照页（Android 原生 CameraX）：
 * - 强制使用后置主摄 + 4:3 完整传感器广角视野 + 1.0x 变焦 + 静态高质量拍照（杜绝 16:9 裁切放大与视频流发糊）
 * - 支持连续自动对焦 + 点击屏幕任意处即时对焦测光
 * - 底部仅保留「返回 + 超大快门」，拍完仅保留底部超大「重拍 / 用这张」，方便单手大拇指操作
 * - 任何硬件/权限异常统一返回 fallback 标记，由前端自动无感回退系统相机
 */
public class NativeCameraActivity extends AppCompatActivity {

    public static final String EXTRA_IMAGE_PATH = "image_path";
    public static final String EXTRA_FALLBACK = "fallback";
    public static final String EXTRA_ERROR = "error";
    public static final int RESULT_FALLBACK = RESULT_FIRST_USER;
    public static final int RESULT_PERMISSION_DENIED = RESULT_FIRST_USER + 1;

    private static final int MAX_IMAGE_EDGE = 2400;
    private static final int JPEG_QUALITY = 92;
    private static final long CAPTURE_TIMEOUT_MS = 8000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable captureTimeoutTask;
    private Runnable autoFocusTask;
    private int captureSeq = 0;

    private PreviewView previewView;
    private ImageView capturedImageView;
    private View focusRingView;
    private TextView hintBanner;
    private LinearLayout captureBar;
    private LinearLayout reviewBar;
    private View shutterButton;
    private ProgressBar captureSpinner;

    private ProcessCameraProvider cameraProvider;
    private ImageCapture imageCapture;
    private Camera camera;
    private ExecutorService ioExecutor;

    private boolean capturing = false;
    private boolean confirmed = false;
    private File currentPhotoFile;
    private Bitmap currentPreviewBitmap;

    private final ActivityResultLauncher<String> permissionLauncher =
        registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            if (granted) {
                startCamera();
            } else {
                finishWithPermissionDenied("未授予相机权限");
            }
        });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ioExecutor = Executors.newSingleThreadExecutor();
        cleanupStaleCacheFilesAsync();

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat insetsCtrl = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (insetsCtrl != null) {
            insetsCtrl.setAppearanceLightStatusBars(false);
            insetsCtrl.setAppearanceLightNavigationBars(false);
        }

        buildUi();

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (capturing) return;
                if (currentPhotoFile != null) {
                    retakePhoto();
                } else {
                    setResult(RESULT_CANCELED);
                    finish();
                }
            }
        });

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA);
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.BLACK);
        root.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // 顶部安全区 + 中间取景/预览容器
        FrameLayout stage = new FrameLayout(this);
        stage.setBackgroundColor(Color.BLACK);
        LinearLayout.LayoutParams stageLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        );
        root.addView(stage, stageLp);

        previewView = new PreviewView(this);
        previewView.setImplementationMode(PreviewView.ImplementationMode.PERFORMANCE);
        previewView.setScaleType(PreviewView.ScaleType.FIT_CENTER);
        stage.addView(previewView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // 拍完后的高清静态图预览（FIT_CENTER 完整展示，绝不裁切边缘）
        capturedImageView = new ImageView(this);
        capturedImageView.setScaleType(ImageView.ScaleType.FIT_CENTER);
        capturedImageView.setBackgroundColor(Color.BLACK);
        capturedImageView.setVisibility(View.GONE);
        stage.addView(capturedImageView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // 点击对焦绿色指示环
        focusRingView = new View(this);
        int ringSize = dp(68);
        GradientDrawable ringDrawable = new GradientDrawable();
        ringDrawable.setShape(GradientDrawable.OVAL);
        ringDrawable.setColor(Color.TRANSPARENT);
        ringDrawable.setStroke(dp(2), Color.parseColor("#34D399"));
        focusRingView.setBackground(ringDrawable);
        focusRingView.setVisibility(View.GONE);
        stage.addView(focusRingView, new FrameLayout.LayoutParams(ringSize, ringSize));

        // 顶部简洁提示胶囊
        hintBanner = new TextView(this);
        hintBanner.setText("把整张检码单放进画面 · 点纸面可对焦");
        hintBanner.setTextColor(Color.WHITE);
        hintBanner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        hintBanner.setTypeface(Typeface.DEFAULT_BOLD);
        hintBanner.setPadding(dp(14), dp(7), dp(14), dp(7));
        GradientDrawable hintBg = new GradientDrawable();
        hintBg.setColor(Color.parseColor("#99000000"));
        hintBg.setCornerRadius(dp(20));
        hintBanner.setBackground(hintBg);
        FrameLayout.LayoutParams hintLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.TOP | Gravity.CENTER_HORIZONTAL
        );
        hintLp.topMargin = dp(16);
        stage.addView(hintBanner, hintLp);

        // 点击取景画面任意位置触发原生对焦 + 测光
        previewView.setOnTouchListener((v, event) -> {
            if (event.getAction() == MotionEvent.ACTION_UP && camera != null && !capturing && currentPhotoFile == null) {
                triggerTapFocus(event.getX(), event.getY());
            }
            return true;
        });

        // 底部大拇指单手操作区（极简无多余按钮）
        FrameLayout bottomContainer = new FrameLayout(this);
        bottomContainer.setBackgroundColor(Color.parseColor("#F2000000"));
        bottomContainer.setPadding(dp(20), dp(18), dp(20), dp(22));
        root.addView(bottomContainer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        // 1) 取景态底部栏：左返回 + 中间超大快门 + 右侧留白对称
        captureBar = new LinearLayout(this);
        captureBar.setOrientation(LinearLayout.HORIZONTAL);
        captureBar.setGravity(Gravity.CENTER_VERTICAL);
        bottomContainer.addView(captureBar, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView closeBtn = new TextView(this);
        closeBtn.setText("✕\n返回");
        closeBtn.setGravity(Gravity.CENTER);
        closeBtn.setTextColor(Color.WHITE);
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        closeBtn.setTypeface(Typeface.DEFAULT_BOLD);
        closeBtn.setMinWidth(dp(72));
        closeBtn.setMinHeight(dp(64));
        closeBtn.setOnClickListener(v -> {
            if (capturing) return;
            setResult(RESULT_CANCELED);
            finish();
        });
        captureBar.addView(closeBtn, new LinearLayout.LayoutParams(dp(76), dp(68)));

        View leftSpacer = new View(this);
        captureBar.addView(leftSpacer, new LinearLayout.LayoutParams(0, 1, 1f));

        // 超大居中白色快门圆按钮（内嵌翠绿装饰圆环与拍照加载圈）
        FrameLayout shutterWrap = new FrameLayout(this);
        int shutterSize = dp(80);
        GradientDrawable outerCircle = new GradientDrawable();
        outerCircle.setShape(GradientDrawable.OVAL);
        outerCircle.setColor(Color.WHITE);
        shutterWrap.setBackground(outerCircle);

        View innerRing = new View(this);
        GradientDrawable innerDrawable = new GradientDrawable();
        innerDrawable.setShape(GradientDrawable.OVAL);
        innerDrawable.setColor(Color.WHITE);
        innerDrawable.setStroke(dp(4), Color.parseColor("#059669"));
        innerRing.setBackground(innerDrawable);
        FrameLayout.LayoutParams innerLp = new FrameLayout.LayoutParams(dp(66), dp(66), Gravity.CENTER);
        shutterWrap.addView(innerRing, innerLp);

        captureSpinner = new ProgressBar(this);
        captureSpinner.setIndeterminate(true);
        captureSpinner.setVisibility(View.GONE);
        shutterWrap.addView(captureSpinner, new FrameLayout.LayoutParams(dp(34), dp(34), Gravity.CENTER));

        shutterWrap.setOnClickListener(v -> takePhoto());
        shutterButton = shutterWrap;
        captureBar.addView(shutterWrap, new LinearLayout.LayoutParams(shutterSize, shutterSize));

        View rightSpacer = new View(this);
        captureBar.addView(rightSpacer, new LinearLayout.LayoutParams(0, 1, 1f));

        View rightBalance = new View(this);
        captureBar.addView(rightBalance, new LinearLayout.LayoutParams(dp(76), dp(68)));

        // 2) 预览态底部栏：左右等宽超大「重拍」和「✓ 用这张」
        reviewBar = new LinearLayout(this);
        reviewBar.setOrientation(LinearLayout.HORIZONTAL);
        reviewBar.setVisibility(View.GONE);
        bottomContainer.addView(reviewBar, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        TextView retakeBtn = new TextView(this);
        retakeBtn.setText("重拍");
        retakeBtn.setGravity(Gravity.CENTER);
        retakeBtn.setTextColor(Color.WHITE);
        retakeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        retakeBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable retakeBg = new GradientDrawable();
        retakeBg.setColor(Color.parseColor("#33FFFFFF"));
        retakeBg.setCornerRadius(dp(16));
        retakeBtn.setBackground(retakeBg);
        retakeBtn.setOnClickListener(v -> retakePhoto());
        LinearLayout.LayoutParams retakeLp = new LinearLayout.LayoutParams(0, dp(56), 1f);
        retakeLp.rightMargin = dp(10);
        reviewBar.addView(retakeBtn, retakeLp);

        TextView confirmBtn = new TextView(this);
        confirmBtn.setText("✓ 用这张");
        confirmBtn.setGravity(Gravity.CENTER);
        confirmBtn.setTextColor(Color.WHITE);
        confirmBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        confirmBtn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable confirmBg = new GradientDrawable();
        confirmBg.setColor(Color.parseColor("#10B981"));
        confirmBg.setCornerRadius(dp(16));
        confirmBtn.setBackground(confirmBg);
        confirmBtn.setOnClickListener(v -> confirmPhoto());
        LinearLayout.LayoutParams confirmLp = new LinearLayout.LayoutParams(0, dp(56), 1f);
        confirmLp.leftMargin = dp(10);
        reviewBar.addView(confirmBtn, confirmLp);

        // 安全区 Insets 适配（状态栏 + 底部手势条，全黑沉浸无白边）
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets sys = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            stage.setPadding(0, sys.top, 0, 0);
            bottomContainer.setPadding(dp(20), dp(18), dp(20), Math.max(dp(24), sys.bottom + dp(14)));
            return insets;
        });

        setContentView(root);
    }

    private void startCamera() {
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(this);
        future.addListener(() -> {
            try {
                cameraProvider = future.get();
                bindCameraUseCases();
            } catch (Exception e) {
                finishWithFallback("相机初始化失败: " + e.getMessage());
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void bindCameraUseCases() {
        if (cameraProvider == null || isFinishing() || isDestroyed()) return;

        // 预览与静态拍照分离 ResolutionSelector：强制 4:3 广角视野，并为静态拍照显式锁定最高可用画质
        ResolutionSelector previewSelector = new ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
            .build();

        ResolutionSelector captureSelector = new ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
            .setResolutionStrategy(ResolutionStrategy.HIGHEST_AVAILABLE_STRATEGY)
            .build();

        Preview preview = new Preview.Builder()
            .setResolutionSelector(previewSelector)
            .build();
        preview.setSurfaceProvider(previewView.getSurfaceProvider());

        imageCapture = new ImageCapture.Builder()
            .setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY)
            .setFlashMode(ImageCapture.FLASH_MODE_OFF)
            .setResolutionSelector(captureSelector)
            .build();

        CameraSelector selector = CameraSelector.DEFAULT_BACK_CAMERA;
        try {
            cameraProvider.unbindAll();
            camera = cameraProvider.bindToLifecycle(this, selector, preview, imageCapture);
            // 确保 1.0x 标准广角主摄，绝不意外停留在长焦
            camera.getCameraControl().setZoomRatio(1.0f);
            scheduleInitialAutoFocus();
        } catch (Exception e) {
            finishWithFallback("无法绑定后置摄像头: " + e.getMessage());
        }
    }

    private void cancelAutoFocusTask() {
        if (autoFocusTask != null) {
            mainHandler.removeCallbacks(autoFocusTask);
            autoFocusTask = null;
        }
    }

    /** 取景布局就绪后自动向画面中心触发一次静默 AF/AE 对焦，辅助大底主摄近拍合焦；若用户先手动点击对焦则自动取消 */
    private void scheduleInitialAutoFocus() {
        cancelAutoFocusTask();
        autoFocusTask = () -> {
            autoFocusTask = null;
            if (camera == null || capturing || currentPhotoFile != null || isFinishing() || isDestroyed()) {
                return;
            }
            int w = previewView.getWidth();
            int h = previewView.getHeight();
            if (w <= 0 || h <= 0) return;
            try {
                MeteringPoint center = previewView.getMeteringPointFactory().createPoint(w / 2f, h / 2f);
                FocusMeteringAction action = new FocusMeteringAction.Builder(
                    center,
                    FocusMeteringAction.FLAG_AF | FocusMeteringAction.FLAG_AE
                )
                    .setAutoCancelDuration(3, TimeUnit.SECONDS)
                    .build();
                camera.getCameraControl().startFocusAndMetering(action);
            } catch (Exception ignored) {
            }
        };
        previewView.post(() -> {
            if (autoFocusTask != null && !isFinishing() && !isDestroyed()) {
                mainHandler.postDelayed(autoFocusTask, 350L);
            }
        });
    }

    private void triggerTapFocus(float x, float y) {
        if (camera == null) return;
        cancelAutoFocusTask();
        try {
            MeteringPoint point = previewView.getMeteringPointFactory().createPoint(x, y);
            FocusMeteringAction action = new FocusMeteringAction.Builder(
                point,
                FocusMeteringAction.FLAG_AF | FocusMeteringAction.FLAG_AE
            )
                .setAutoCancelDuration(3, TimeUnit.SECONDS)
                .build();
            camera.getCameraControl().startFocusAndMetering(action);

            // 显示翠绿色对焦圆环反馈（加上 previewView 偏移以精准贴合手指点击位置）
            int half = dp(34);
            focusRingView.setX(previewView.getX() + x - half);
            focusRingView.setY(previewView.getY() + y - half);
            focusRingView.setVisibility(View.VISIBLE);
            focusRingView.setScaleX(1.25f);
            focusRingView.setScaleY(1.25f);
            focusRingView.setAlpha(1f);
            focusRingView.animate().cancel();
            focusRingView.animate()
                .setStartDelay(0)
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(180)
                .withEndAction(() -> focusRingView.animate()
                    .alpha(0f)
                    .setStartDelay(650)
                    .setDuration(250)
                    .withEndAction(() -> focusRingView.setVisibility(View.GONE))
                    .start())
                .start();
        } catch (Exception ignored) {
        }
    }

    private void cancelCaptureTimeout() {
        if (captureTimeoutTask != null) {
            mainHandler.removeCallbacks(captureTimeoutTask);
            captureTimeoutTask = null;
        }
    }

    private void takePhoto() {
        if (capturing || imageCapture == null || currentPhotoFile != null) return;
        cancelAutoFocusTask();
        capturing = true;
        final int seq = ++captureSeq;
        shutterButton.setEnabled(false);
        captureSpinner.setVisibility(View.VISIBLE);

        // 8 秒拍照超时保护：万一厂商 HAL 层卡住自动释放并无感回退系统相机，绝不卡死
        cancelCaptureTimeout();
        captureTimeoutTask = () -> {
            if (!capturing || captureSeq != seq || isFinishing() || isDestroyed()) return;
            capturing = false;
            shutterButton.setEnabled(true);
            captureSpinner.setVisibility(View.GONE);
            finishWithFallback("拍照响应超时");
        };
        mainHandler.postDelayed(captureTimeoutTask, CAPTURE_TIMEOUT_MS);

        File rawFile = new File(getCacheDir(), "yh_raw_" + System.currentTimeMillis() + ".jpg");
        ImageCapture.OutputFileOptions options = new ImageCapture.OutputFileOptions.Builder(rawFile).build();

        imageCapture.takePicture(options, ioExecutor, new ImageCapture.OnImageSavedCallback() {
            @Override
            public void onImageSaved(@NonNull ImageCapture.OutputFileResults outputFileResults) {
                try {
                    File normalized = normalizeAndCompressPhoto(rawFile);
                    // normalized 已经是 <= 2400px 的规范高清成图，直接原尺寸解码预览，杜绝 inSampleSize=2 砍半发糊
                    Bitmap previewBmp = BitmapFactory.decodeFile(normalized.getAbsolutePath());
                    if (previewBmp == null) {
                        safeDelete(normalized);
                        throw new IllegalStateException("无法生成照片预览");
                    }
                    runOnUiThread(() -> {
                        cancelCaptureTimeout();
                        if (captureSeq != seq || isFinishing() || isDestroyed()) {
                            safeDelete(normalized);
                            if (!previewBmp.isRecycled()) previewBmp.recycle();
                            return;
                        }
                        capturing = false;
                        shutterButton.setEnabled(true);
                        captureSpinner.setVisibility(View.GONE);
                        showReviewMode(normalized, previewBmp);
                    });
                } catch (Throwable t) {
                    safeDelete(rawFile);
                    runOnUiThread(() -> {
                        cancelCaptureTimeout();
                        if (captureSeq != seq || isFinishing() || isDestroyed()) return;
                        capturing = false;
                        shutterButton.setEnabled(true);
                        captureSpinner.setVisibility(View.GONE);
                        finishWithFallback("处理照片失败: " + t.getMessage());
                    });
                }
            }

            @Override
            public void onError(@NonNull ImageCaptureException exception) {
                safeDelete(rawFile);
                runOnUiThread(() -> {
                    cancelCaptureTimeout();
                    if (captureSeq != seq || isFinishing() || isDestroyed()) return;
                    capturing = false;
                    shutterButton.setEnabled(true);
                    captureSpinner.setVisibility(View.GONE);
                    finishWithFallback("拍照失败: " + exception.getMessage());
                });
            }
        });
    }

    /** 矫正 EXIF 方向并按最长边 <= 1800px 高清重编码，提前降采样防高像素 OOM */
    private File normalizeAndCompressPhoto(File rawFile) throws Exception {
        int rotation = 0;
        try {
            ExifInterface exif = new ExifInterface(rawFile.getAbsolutePath());
            int orientation = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            if (orientation == ExifInterface.ORIENTATION_ROTATE_90) rotation = 90;
            else if (orientation == ExifInterface.ORIENTATION_ROTATE_180) rotation = 180;
            else if (orientation == ExifInterface.ORIENTATION_ROTATE_270) rotation = 270;
        } catch (Exception ignored) {
        }

        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(rawFile.getAbsolutePath(), bounds);

        int maxOrig = Math.max(bounds.outWidth, bounds.outHeight);
        int sampleSize = 1;
        while (maxOrig / (sampleSize * 2) >= MAX_IMAGE_EDGE) {
            sampleSize *= 2;
        }

        BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
        decodeOpts.inSampleSize = sampleSize;
        Bitmap decoded = BitmapFactory.decodeFile(rawFile.getAbsolutePath(), decodeOpts);
        if (decoded == null) {
            throw new IllegalStateException("无法解码拍摄的照片");
        }

        Bitmap finalBmp = decoded;
        File outFile = new File(getCacheDir(), "yh_photo_" + System.currentTimeMillis() + ".jpg");
        boolean ok = false;
        try {
            int w = decoded.getWidth();
            int h = decoded.getHeight();
            int curMax = Math.max(w, h);
            float scale = curMax > MAX_IMAGE_EDGE ? (float) MAX_IMAGE_EDGE / (float) curMax : 1f;

            if (rotation != 0 || scale < 0.999f) {
                Matrix matrix = new Matrix();
                if (scale < 0.999f) {
                    matrix.postScale(scale, scale);
                }
                if (rotation != 0) {
                    matrix.postRotate(rotation);
                }
                finalBmp = Bitmap.createBitmap(decoded, 0, 0, w, h, matrix, true);
                if (finalBmp != decoded) {
                    decoded.recycle();
                }
            }

            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                ok = finalBmp.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, fos);
                fos.flush();
            }
            if (!ok || !outFile.exists() || outFile.length() == 0) {
                throw new IllegalStateException("压缩保存照片失败");
            }
            return outFile;
        } catch (Throwable t) {
            safeDelete(outFile);
            throw t instanceof Exception ? (Exception) t : new RuntimeException(t);
        } finally {
            if (!finalBmp.isRecycled()) {
                finalBmp.recycle();
            }
            if (finalBmp != decoded && !decoded.isRecycled()) {
                decoded.recycle();
            }
            safeDelete(rawFile);
        }
    }

    private void cleanupStaleCacheFilesAsync() {
        ioExecutor.execute(() -> {
            try {
                File dir = getCacheDir();
                File[] files = dir != null ? dir.listFiles() : null;
                if (files == null) return;
                long cutoff = System.currentTimeMillis() - 60L * 60L * 1000L;
                for (File f : files) {
                    String name = f.getName();
                    if ((name.startsWith("yh_raw_") || name.startsWith("yh_photo_"))
                        && f.lastModified() < cutoff) {
                        safeDelete(f);
                    }
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void showReviewMode(File photoFile, Bitmap previewBmp) {
        releasePreviewBitmap();
        currentPhotoFile = photoFile;
        currentPreviewBitmap = previewBmp;
        capturedImageView.setImageBitmap(previewBmp);
        capturedImageView.setVisibility(View.VISIBLE);
        previewView.setVisibility(View.INVISIBLE);
        hintBanner.setVisibility(View.GONE);
        focusRingView.setVisibility(View.GONE);
        captureBar.setVisibility(View.GONE);
        reviewBar.setVisibility(View.VISIBLE);
    }

    private void retakePhoto() {
        safeDelete(currentPhotoFile);
        currentPhotoFile = null;
        capturedImageView.setImageDrawable(null);
        capturedImageView.setVisibility(View.GONE);
        releasePreviewBitmap();
        previewView.setVisibility(View.VISIBLE);
        hintBanner.setVisibility(View.VISIBLE);
        reviewBar.setVisibility(View.GONE);
        captureBar.setVisibility(View.VISIBLE);
        scheduleInitialAutoFocus();
    }

    private void confirmPhoto() {
        if (currentPhotoFile == null || !currentPhotoFile.exists()) {
            retakePhoto();
            return;
        }
        confirmed = true;
        Intent result = new Intent();
        result.putExtra(EXTRA_IMAGE_PATH, currentPhotoFile.getAbsolutePath());
        setResult(RESULT_OK, result);
        finish();
    }

    private void finishWithFallback(String reason) {
        cancelCaptureTimeout();
        Intent result = new Intent();
        result.putExtra(EXTRA_FALLBACK, true);
        result.putExtra(EXTRA_ERROR, reason);
        setResult(RESULT_FALLBACK, result);
        finish();
    }

    private void finishWithPermissionDenied(String reason) {
        cancelCaptureTimeout();
        Intent result = new Intent();
        result.putExtra(EXTRA_ERROR, reason);
        setResult(RESULT_PERMISSION_DENIED, result);
        finish();
    }

    private void releasePreviewBitmap() {
        if (currentPreviewBitmap != null) {
            if (!currentPreviewBitmap.isRecycled()) {
                currentPreviewBitmap.recycle();
            }
            currentPreviewBitmap = null;
        }
    }

    private void safeDelete(File f) {
        if (f != null && f.exists()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            getResources().getDisplayMetrics()
        ));
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        cancelAutoFocusTask();
        cancelCaptureTimeout();
        if (!confirmed) {
            safeDelete(currentPhotoFile);
        }
        capturedImageView.setImageDrawable(null);
        releasePreviewBitmap();
        if (ioExecutor != null) {
            ioExecutor.shutdownNow();
        }
    }
}
