package cn.goesm.jpersonalcba;

import android.content.*;
import android.database.Cursor;
import android.database.sqlite.*;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.*;
import java.security.KeyStore;
import java.time.LocalDate;
import java.util.*;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

// Only called from the serial storage worker. The generation identifies the
// current local book, not a remote account. A restore always creates a new one.
final class LedgerStore extends SQLiteOpenHelper {
    private static final String KEY = "cba.v1.private";
    private final File dir;
    LedgerStore(Context context) {
        super(context, "ledger-v2.db", null, 1);
        dir = context.getNoBackupFilesDir();
    }
    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE book(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
        db.execSQL("CREATE TABLE backup(id TEXT, k TEXT, v TEXT NOT NULL, PRIMARY KEY(id,k))");
        db.execSQL("CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
        put(db, "settings", "generation", nextGen());
    }
    @Override public void onUpgrade(SQLiteDatabase db, int oldV, int newV) {
        throw new IllegalStateException("无法迁移此版本");
    }
    static String nextGen() {return "g-" + UUID.randomUUID();}
    private static void put(SQLiteDatabase db, String table, String key, String value) {
        db.execSQL("INSERT OR REPLACE INTO " + table + " (k,v) VALUES (?,?)", new Object[]{key,value});
    }
    String setting(String k, String def) {
        try (Cursor c = getReadableDatabase().rawQuery("SELECT v FROM settings WHERE k=?", new String[]{k})) {
            return c.moveToFirst() ? c.getString(0) : def;
        }
    }
    void settingWrite(String k, String v) {put(getWritableDatabase(),"settings",k,v);}
    JSONArray scope() {return new JSONArray().put("android").put(setting("generation",""));}
    void check(JSONObject opts) throws Exception {
        if (opts.isNull("scope")) return;
        if (!new JSONArray(opts.get("scope").toString()).toString().equals(scope().toString()))
            throw new IOException("账本已切换，请重新打开");
    }
    JSONObject load(String backup) throws Exception {
        String sql = backup == null ? "SELECT k,v FROM book ORDER BY k" : "SELECT k,v FROM backup WHERE id=? ORDER BY k";
        String[] args = backup == null ? null : new String[]{backup};
        JSONObject meta = null;
        Map<String,JSONObject> byId = new HashMap<>();
        try (Cursor c = getReadableDatabase().rawQuery(sql,args)) {
            boolean more = c.moveToFirst();
            while (more) {
                String k = c.getString(0);
                if (k.indexOf('#')!=-1) throw new IOException("账本分段缺失");
                StringBuilder row = new StringBuilder(c.getString(1));
                int part=1;
                more = c.moveToNext();
                while (more && c.getString(0).startsWith(k+"#")) {
                    if (!c.getString(0).equals(partKey(k,part++))) throw new IOException("账本分段顺序错误");
                    row.append(c.getString(1));
                    more=c.moveToNext();
                }
                if ("meta".equals(k)) meta = new JSONObject(row.toString());
                else {
                    JSONArray day = new JSONArray(row.toString());
                    for (int i=0; i<day.length(); i++) {
                        JSONObject entry = day.getJSONObject(i);
                        if (byId.put(entry.getString("id"),entry) != null) throw new IOException("账目编号重复");
                    }
                }
            }
        }
        if (meta == null && byId.isEmpty() && backup == null && !setting("hasBook","").equals("1")) return null;
        if (meta == null) throw new IOException("账本数据不完整");
        JSONArray order = meta.getJSONArray("entries"), entries = new JSONArray();
        for (int i=0; i<order.length(); i++) {
            JSONObject entry = byId.remove(order.getString(i));
            if (entry == null) throw new IOException("账本缺少记录");
            entries.put(entry);
        }
        if (!byId.isEmpty()) throw new IOException("账目索引异常");
        return meta.put("entries",entries);
    }
    JSONArray backups() {
        JSONArray result = new JSONArray();
        try (Cursor c = getReadableDatabase().rawQuery("SELECT DISTINCT id FROM backup ORDER BY id DESC",null)) {
            while (c.moveToNext()) result.put(c.getString(0));
        }
        return result;
    }
    void save(JSONObject state, boolean restore, JSONObject opts) throws Exception {
        check(opts);
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            String today = LocalDate.now().toString();
            if (setting("hasBook","").equals("1") && (restore || !today.equals(setting("backupDay","")))) {
                String id = today + (restore ? " 导入前 " + java.time.LocalTime.now().toString() : " 自动备份");
                db.execSQL("INSERT OR IGNORE INTO backup SELECT ?, k, v FROM book",new Object[]{id});
                if (!restore) settingWrite("backupDay", today);
                db.execSQL("DELETE FROM backup WHERE id NOT IN (SELECT DISTINCT id FROM backup ORDER BY id DESC LIMIT 14)");
            }
            Map<String,String> old = new HashMap<>();
            try (Cursor c = db.rawQuery("SELECT k,v FROM book",null)) {
                while (c.moveToNext()) old.put(c.getString(0),c.getString(1));
            }
            Map<String,JSONArray> days = new HashMap<>();
            JSONArray entries = state.getJSONArray("entries"), index = new JSONArray();
            for (int i=0; i<entries.length(); i++) {
                JSONObject entry = entries.getJSONObject(i);
                index.put(entry.getString("id"));
                days.computeIfAbsent(entry.getString("date"), k -> new JSONArray()).put(entry);
            }
            state.put("entries",index);
            writeChanged(db,old,"meta",state.toString());
            for (Map.Entry<String,JSONArray> item:days.entrySet())
                writeChanged(db,old,item.getKey(),item.getValue().toString());
            for (String key:old.keySet()) db.delete("book","k=?",new String[]{key});
            settingWrite("hasBook","1");
            if (restore) settingWrite("generation", nextGen());
            db.setTransactionSuccessful();
        } finally {db.endTransaction();}
    }
    // Keep rows inside CursorWindow on Android 8 as well as recent systems.
    private static String partKey(String key, int part) {
        return part==0 ? key : key+"#"+String.format(Locale.ROOT,"%06d",part);
    }
    private void writeChanged(SQLiteDatabase db, Map<String,String> old, String k, String v) {
        for (int start=0, part=0;start<v.length();part++) {
            int end=Math.min(v.length(),start+262144);
            if (end<v.length() && Character.isHighSurrogate(v.charAt(end-1))) end--;
            String value=v.substring(start,end), key=partKey(k,part);
            if (!value.equals(old.remove(key))) put(db,"book",key,value);
            start=end;
        }
    }
    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY)) return (SecretKey)ks.getKey(KEY,null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return gen.generateKey();
    }
    private AtomicFile secret(String name) throws IOException {
        if (!name.matches("[a-zA-Z0-9._-]{1,160}")) throw new IOException("无效储存项");
        return new AtomicFile(new File(dir, "sealed-" + name));
    }
    Object readSecret(String name) throws Exception {
        AtomicFile file = secret(name);
        byte[] data;
        try {data = file.readFully();} catch (FileNotFoundException e) {
            if (file.getBaseFile().exists()) throw e;
            return JSONObject.NULL;
        }
        if (data.length < 28) throw new IOException("加密数据损坏");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128,data,0,12));
        cipher.updateAAD(name.getBytes("UTF-8"));
        return new JSONTokener(new String(cipher.doFinal(data,12,data.length-12), "UTF-8")).nextValue();
    }
    void writeSecret(String name, Object value) throws Exception {
        AtomicFile file = secret(name);
        if (value == JSONObject.NULL) {file.delete(); return;}
        String text = value instanceof String ? JSONObject.quote((String)value) : value.toString();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        cipher.updateAAD(name.getBytes("UTF-8"));
        byte[] encrypted = cipher.doFinal(text.getBytes("UTF-8"));
        FileOutputStream s = file.startWrite();
        try {s.write(cipher.getIV()); s.write(encrypted); file.finishWrite(s);}
        catch (IOException ex) {file.failWrite(s); throw ex;}
    }
    String cloudName() {return "cloud-" + setting("generation","");}
}
