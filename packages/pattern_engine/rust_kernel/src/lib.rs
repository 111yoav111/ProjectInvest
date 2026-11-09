//! Rust version of the scan hot path, for a head-to-head test against Numba.
//!  - fused_scan: same kernel as the Numba one (input = inverse-FFT output)
//!  - scan_full : spectrum multiply + inverse real FFT + kernel fused per row,
//!                so the big (rows x L) correlation array never exists.
use num_complex::Complex32;
use numpy::{IntoPyArray, PyArray2, PyReadonlyArray1, PyReadonlyArray2};
use pyo3::prelude::*;
use rayon::prelude::*;
use realfft::RealFftPlanner;

#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn scan_row(conv: &[f32], off: usize, xc: &[f32], first: i64, last: i64, m: usize, p: usize,
            lo: f64, hi: f64, b: usize, best: &mut [f64], bpos: &mut [i64]) {
    best.fill(f64::NEG_INFINITY);
    bpos.fill(0);
    let (mut s1, mut s2) = (0.0f64, 0.0f64);
    for &v in &xc[..m] {
        let v = v as f64;
        s1 += v;
        s2 += v * v;
    }
    let mf = m as f64;
    let mi = m as i64;
    for t in 0..p {
        if t > 0 {
            let a = xc[t - 1] as f64;
            let c = xc[t + m - 1] as f64;
            s1 += c - a;
            s2 += c * c - a * a;
        }
        let ti = t as i64;
        if ti < first || ti + mi - 1 > last {
            continue;
        }
        let mu = s1 / mf;
        let var = s2 / mf - mu * mu;
        if var <= 1e-12 {
            continue;
        }
        let sig = var.sqrt();
        if sig < lo || sig > hi {
            continue;
        }
        let r = conv[off + t] as f64 / (mf * sig);
        let k = t / b;
        if r > best[k] {
            best[k] = r;
            bpos[k] = ti;
        }
    }
}

type Out<'py> = (Bound<'py, PyArray2<f64>>, Bound<'py, PyArray2<i64>>);

#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn fused_scan<'py>(py: Python<'py>, conv: PyReadonlyArray2<'py, f32>, xc: PyReadonlyArray2<'py, f32>,
                   first: PyReadonlyArray1<'py, i64>, last: PyReadonlyArray1<'py, i64>,
                   m: usize, p: usize, lo: f64, hi: f64, b: usize) -> PyResult<Out<'py>> {
    let (conv, xc) = (conv.as_array(), xc.as_array());
    let (first, last) = (first.as_slice()?, last.as_slice()?);
    let rows = xc.nrows();
    let nb = p.div_ceil(b);
    let conv_s = conv.as_slice().expect("conv must be C-contiguous");
    let xc_s = xc.as_slice().expect("xc must be C-contiguous");
    let (cl, xl) = (conv.ncols(), xc.ncols());
    let mut best = vec![0f64; rows * nb];
    let mut bpos = vec![0i64; rows * nb];
    py.allow_threads(|| {
        best.par_chunks_mut(nb).zip(bpos.par_chunks_mut(nb)).enumerate().for_each(|(i, (bb, bp))| {
            scan_row(&conv_s[i * cl..(i + 1) * cl], m - 1, &xc_s[i * xl..(i + 1) * xl],
                     first[i], last[i], m, p, lo, hi, b, bb, bp);
        });
    });
    let best = numpy::ndarray::Array2::from_shape_vec((rows, nb), best).unwrap();
    let bpos = numpy::ndarray::Array2::from_shape_vec((rows, nb), bpos).unwrap();
    Ok((best.into_pyarray(py), bpos.into_pyarray(py)))
}

#[pyfunction]
#[allow(clippy::too_many_arguments)]
fn scan_full<'py>(py: Python<'py>, xf: PyReadonlyArray2<'py, Complex32>, qf: PyReadonlyArray1<'py, Complex32>,
                  xc: PyReadonlyArray2<'py, f32>, first: PyReadonlyArray1<'py, i64>,
                  last: PyReadonlyArray1<'py, i64>, l: usize, m: usize, p: usize,
                  lo: f64, hi: f64, b: usize) -> PyResult<Out<'py>> {
    let (xf, xc) = (xf.as_array(), xc.as_array());
    let qf = qf.as_slice()?;
    let (first, last) = (first.as_slice()?, last.as_slice()?);
    let rows = xc.nrows();
    let nb = p.div_ceil(b);
    let xf_s = xf.as_slice().expect("xf must be C-contiguous");
    let xc_s = xc.as_slice().expect("xc must be C-contiguous");
    let (fl, xl) = (xf.ncols(), xc.ncols());
    let c2r = RealFftPlanner::<f32>::new().plan_fft_inverse(l);
    let scale = 1.0f32 / l as f32;
    let mut best = vec![0f64; rows * nb];
    let mut bpos = vec![0i64; rows * nb];
    py.allow_threads(|| {
        best.par_chunks_mut(nb).zip(bpos.par_chunks_mut(nb)).enumerate().for_each_init(
            || (vec![Complex32::new(0.0, 0.0); fl], vec![0f32; l], c2r.make_scratch_vec()),
            |(spec, conv, scratch), (i, (bb, bp))| {
                let row = &xf_s[i * fl..(i + 1) * fl];
                for k in 0..fl {
                    spec[k] = row[k] * qf[k] * scale;
                }
                spec[0].im = 0.0;
                if l % 2 == 0 {
                    spec[fl - 1].im = 0.0;
                }
                let _ = c2r.process_with_scratch(spec, conv, scratch);
                scan_row(conv, m - 1, &xc_s[i * xl..(i + 1) * xl], first[i], last[i], m, p, lo, hi, b, bb, bp);
            });
    });
    let best = numpy::ndarray::Array2::from_shape_vec((rows, nb), best).unwrap();
    let bpos = numpy::ndarray::Array2::from_shape_vec((rows, nb), bpos).unwrap();
    Ok((best.into_pyarray(py), bpos.into_pyarray(py)))
}

#[pymodule]
fn pattern_kernel(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(fused_scan, m)?)?;
    m.add_function(wrap_pyfunction!(scan_full, m)?)?;
    Ok(())
}
