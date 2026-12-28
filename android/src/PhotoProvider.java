package cn.goesm.jpersonalcba;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;

// Only the scratch image, never ledger data, is exposed to a selected camera app.
public final class PhotoProvider extends ContentProvider {
    static final Uri URI = Uri.parse("content://cn.goesm.jpersonalcba.photo/capture.jpg");
    @Override public boolean onCreate() {return true;}
    @Override public String getType(Uri uri) {return URI.equals(uri) ? "image/jpeg" : null;}
    private File image() {return new File(getContext().getCacheDir(), "capture.jpg");}
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!URI.equals(uri)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(image(), ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        if (!URI.equals(uri)) return null;
        MatrixCursor cursor = new MatrixCursor(projection == null ?
            new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection);
        MatrixCursor.RowBuilder row = cursor.newRow();
        for (String col : cursor.getColumnNames()) row.add(OpenableColumns.DISPLAY_NAME.equals(col) ?
            "capture.jpg" : OpenableColumns.SIZE.equals(col) ? image().length() : null);
        return cursor;
    }
    @Override public Uri insert(Uri uri, ContentValues values) {throw new UnsupportedOperationException();}
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) {throw new UnsupportedOperationException();}
    @Override public int delete(Uri uri, String s, String[] a) {throw new UnsupportedOperationException();}
}
