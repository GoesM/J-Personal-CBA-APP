package cn.goesm.jpersonalcba;

import android.app.*;
import android.content.*;
import android.content.pm.*;
import android.graphics.Color;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.URL;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://cba-app.invalid/";
    private static final int FILES = 1, IMPORT = 2, EXPORT = 3;
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final ExecutorService network = Executors.newFixedThreadPool(3);
    private final ConcurrentMap<String,String> replies = new ConcurrentHashMap<>();
    private final Set<String> icons = new HashSet<>(Arrays.asList("INTJ","ENTJ","INFJ","ENFJ","ISTJ","ESTJ","ISFJ","ESFJ"));
    private WebView web;
    private LedgerStore store;
    private ValueCallback<Uri[]> files;
    private String documentId;
    private volatile boolean closed;
    private boolean ready;
    private boolean exiting;
    private boolean takingPhoto;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new LedgerStore(getApplicationContext());
        FrameLayout layout = new FrameLayout(this);
        layout.setBackgroundColor(Color.rgb(247,247,244));
        web = new WebView(this);
        layout.addView(web,new FrameLayout.LayoutParams(-1,-1));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().getInsetsController().setSystemBarsAppearance(
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            layout.setOnApplyWindowInsetsListener((view,wi) -> {
                android.graphics.Insets i = wi.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(i.left,i.top,i.right,i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(layout);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setSupportMultipleWindows(false);
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                String url = req.getUrl().toString();
                if (url.startsWith(ORIGIN) && req.getMethod().equals("GET")) {
                    String asset = url.substring(ORIGIN.length());
                    if (asset.matches("[A-Za-z0-9_./-]+") && !asset.contains("..") &&
                            (!req.isForMainFrame() || asset.equals("src/index.html"))) {
                        String mime = asset.endsWith(".js") ? "application/javascript" : asset.endsWith(".css") ? "text/css"
                            : asset.endsWith(".png") ? "image/png" : asset.equals("src/index.html") ? "text/html" : null;
                        if (mime != null) try {
                            return new WebResourceResponse(mime, "UTF-8",200,"OK",Collections.singletonMap("Cache-Control","no-store"),getAssets().open(asset));
                        } catch (IOException ignored) {}
                    }
                }
                return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",null,new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onPageFinished(WebView view, String url) {
                ready = url.equals(ORIGIN + "src/index.html");
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (files != null) {callback.onReceiveValue(null); return true;}
                files = callback;
                new AlertDialog.Builder(MainActivity.this).setTitle("添加账单")
                    .setItems(new String[]{"拍照","从相册选择","选择 CSV、TXT 或图片"},(d,which) -> {
                        try {chooseAttachment(which);}
                        catch (Exception e) {
                            finishFiles(null);
                            Toast.makeText(MainActivity.this,"当前设备不支持此操作",Toast.LENGTH_SHORT).show();
                        }
                    }).setOnCancelListener(d -> finishFiles(null)).show();
                return true;
            }
        });
        web.addJavascriptInterface(new NativeBridge(), "CbaNative");
        web.loadUrl(ORIGIN + "src/index.html");
    }

    private void chooseAttachment(int which) {
        takingPhoto = which == 0;
        if (which == 0) {
            new File(getCacheDir(),"capture.jpg").delete();
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            camera.putExtra(MediaStore.EXTRA_OUTPUT,PhotoProvider.URI);
            camera.setClipData(ClipData.newRawUri("账单",PhotoProvider.URI));
            camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(camera,FILES);
        } else {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(which == 1 ? "image/*" : "*/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);
            startActivityForResult(intent,FILES);
        }
    }
    private void finishFiles(Uri[] result) {
        if (files == null) return;
        takingPhoto = false;
        ValueCallback<Uri[]> cb = files;
        files = null;
        cb.onReceiveValue(result);
    }
    private boolean allowed(Uri uri) {
        return uri != null && "content".equals(uri.getScheme()) && uri.getAuthority()!=null &&
            !uri.getAuthority().equals(PhotoProvider.URI.getAuthority());
    }
    private void document(String id,boolean save) {
        if (documentId != null) {error(id,"已有文件操作进行中"); return;}
        documentId = id;
        try {
            Intent intent = new Intent(save ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(save ? "application/json" : "*/*");
            if (save) intent.putExtra(Intent.EXTRA_TITLE,"J人-记账APP-" + java.time.LocalDate.now() + ".json");
            startActivityForResult(intent,save ? EXPORT : IMPORT);
        } catch (Exception e) {documentId = null; error(id,"无法打开文件选择器");}
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request,result,data);
        if (request == FILES) {
            revokeUriPermission(PhotoProvider.URI,Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (result != RESULT_OK) {finishFiles(null); return;}
            ArrayList<Uri> chosen = new ArrayList<>();
            if (data != null && data.getClipData() != null) {
                ClipData clip = data.getClipData();
                for (int i=0;i<clip.getItemCount() && i<7;i++) {
                    Uri uri = clip.getItemAt(i).getUri();
                    if (allowed(uri)) chosen.add(uri);
                }
            } else if (data != null && allowed(data.getData())) chosen.add(data.getData());
            if (takingPhoto && chosen.isEmpty() && new File(getCacheDir(),"capture.jpg").length()>0) chosen.add(PhotoProvider.URI);
            finishFiles(chosen.isEmpty() ? null : chosen.toArray(new Uri[0]));
        } else if (request == IMPORT || request == EXPORT) {
            String id = documentId;
            documentId = null;
            if (id == null) return;
            Uri uri = data == null ? null : data.getData();
            if (result != RESULT_OK || !allowed(uri)) {reply(id,null); return;}
            disk.execute(() -> {
                try {
                    if (request == IMPORT) {
                        String text = Transport.read(getContentResolver().openInputStream(uri), 40 * Transport.MiB);
                        reply(id,text);
                    } else {
                        JSONObject state = store.load(null);
                        if (state == null) throw new IOException();
                        try (OutputStream out = getContentResolver().openOutputStream(uri,"wt")) {
                            out.write(state.toString().getBytes("UTF-8"));
                        }
                        reply(id,true);
                    }
                } catch (Exception e) {error(id,"文件读写失败，请检查文件权限和大小");}
            });
        }
    }

    private void changeIcon(String next) throws Exception {
        if (!icons.contains(next)) throw new IOException("未知账本形象");
        if (store.setting("type","INTJ").equals(next)) return;
        PackageManager pm = getPackageManager();
        pm.setComponentEnabledSetting(new ComponentName(this,getPackageName()+".Icon"+next),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED,PackageManager.DONT_KILL_APP);
        for (String name:icons) if (!name.equals(next)) {
            pm.setComponentEnabledSetting(new ComponentName(this,getPackageName()+".Icon"+name),
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED,PackageManager.DONT_KILL_APP);
        }
        store.settingWrite("type",next);
    }
    private Object storage(String method, JSONObject a) throws Exception {
        switch (method) {
            case "info": return new JSONObject().put("dataPath","应用私有空间 · 按日保存")
                .put("backupPath","本机最近 14 份").put("scope",store.scope());
            case "load": return store.load(null);
            case "save": store.save(a.getJSONObject("value"),false,a); return true;
            case "restore": {
                String previous = store.cloudName();
                store.save(a.getJSONObject("value"),true,a);
                store.writeSecret(previous,JSONObject.NULL);
                return true;
            }
            case "backups": return store.backups();
            case "old": return store.load(a.getString("value"));
            case "getAppearance": return store.setting("type","INTJ");
            case "setAppearance": store.check(a); changeIcon(a.getString("value")); return new JSONObject().put("type",a.getString("value"));
            case "cloudRead": store.check(a); return store.readSecret(store.cloudName());
            case "cloudWrite": store.check(a); store.writeSecret(store.cloudName(),a.get("value")); return true;
            case "aiScope": return store.scope();
            case "aiRead": return store.readSecret("ai-" + a.getString("value"));
            case "aiWrite": store.writeSecret("ai-" + a.getString("name"),a.get("value")); return true;
            default: throw new IOException("未知操作");
        }
    }

    private final class NativeBridge {
        @JavascriptInterface public String take(String id) {return replies.remove(id);}
        @JavascriptInterface public void invoke(String id,String method,String payload) {
            if (closed || id == null || !id.matches("[0-9]{1,15}") || payload == null) return;
            if ("closeReady".equals(method)) {runOnUiThread(() -> {if(exiting) finish();}); return;}
            if ("import".equals(method) || "export".equals(method)) {
                runOnUiThread(() -> document(id,method.equals("export"))); return;
            }
            boolean online = "cloudRequest".equals(method) || "aiRequest".equals(method) || "checkUpdate".equals(method);
            (online ? network : disk).execute(() -> {
                try {
                    JSONObject args = new JSONObject(payload);
                    if (online) reply(id,Transport.call(method,args));
                    else if ("openWebLink".equals(method)) {
                        URL url = Transport.https(args.getString("value"));
                        runOnUiThread(() -> {
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url.toString())).addCategory(Intent.CATEGORY_BROWSABLE));
                                reply(id,true);
                            } catch (Exception e) {error(id,"未找到浏览器");}
                        });
                    } else reply(id,storage(method,args));
                } catch (Exception e) {
                    String err = e.getClass()==IOException.class && e.getMessage()!=null &&
                        e.getMessage().matches("^(HTTPS |[\\u4e00-\\u9fff]).{0,80}$") ? e.getMessage() : online ?
                        "无法完成网络请求，请检查地址或网络设置" : "无法读取或保存，请检查可用空间与设备凭据";
                    error(id,err);
                }
            });
        }
    }
    private void reply(String id,Object value) {
        String body = value == null ? "null" : value instanceof String ? JSONObject.quote((String)value) : value.toString();
        send(id,body,false);
    }
    private void error(String id,String message) {send(id,JSONObject.quote(message),true);}
    private void send(String id,String body,boolean error) {
        if (closed) return;
        replies.put(id,body);
        runOnUiThread(() -> {
            if (!closed) web.evaluateJavascript("window.cbaReply('" + id + "'," + error + ")",null);
        });
    }
    @Override public void onBackPressed() {
        if (exiting) return;
        if (!ready) {finish();return;}
        web.evaluateJavascript("!!window.cbaBack?.()", handled -> {
            if ("true".equals(handled) || closed || exiting) return;
            exiting = true;
            web.evaluateJavascript("window.cbaExit?.()",null);
            web.postDelayed(() -> {if(!closed && exiting) finish();},3500);
        });
    }
    @Override protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            if (ready) web.evaluateJavascript("window.dispatchEvent(new Event('focus'))",null);
        }
    }
    @Override protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }
    @Override protected void onDestroy() {
        closed = true;
        finishFiles(null);
        web.removeJavascriptInterface("CbaNative");
        web.destroy();
        network.shutdownNow();
        disk.execute(() -> store.close());
        disk.shutdown();
        super.onDestroy();
    }
}
