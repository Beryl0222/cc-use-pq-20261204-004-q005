
export class SingularMatrix extends Error {}

export interface Factor {
  size:number;
  lower:Float64Array;
  diagonalFloor:number;
  conditionHint:number;
}

export function factor(matrix:Float64Array,size:number):Factor {
  if(size<1 || matrix.length!==size*size) {
    throw new RangeError('矩阵大小无效');
  }
  const lower=new Float64Array(matrix.length);
  let high=0;
  let low=Infinity;
  for(let row=0;row<size;row++) {
    for(let col=0;col<=row;col++) {
      let value=matrix[row*size+col];
      for(let step=0;step<col;step++) {
        value-=lower[row*size+step]*lower[col*size+step];
      }
      if(row===col) {
        if(!Number.isFinite(value) || value<=Math.max(1e-12,high*1e-12)) {
          throw new SingularMatrix('协方差矩阵主元不足');
        }
        low=Math.min(low,value);
        high=Math.max(high,value);
        lower[row*size+col]=Math.sqrt(value);
      } else {
        lower[row*size+col]=value/lower[col*size+col];
      }
    }
  }
  return {size,lower,diagonalFloor:low,conditionHint:high/low};
}

export function solve(f:Factor,rhs:Float64Array):Float64Array {
  const {size,lower}=f;
  if(rhs.length!==size) {
    throw new RangeError('矩阵右端大小不一致');
  }
  const out=rhs.slice();
  for(let i=0;i<size;i++) {
    for(let j=0;j<i;j++) {
      out[i]-=lower[i*size+j]*out[j];
    }
    out[i]/=lower[i*size+i];
  }
  for(let i=size-1;i>=0;i--) {
    for(let j=i+1;j<size;j++) {
      out[i]-=lower[j*size+i]*out[j];
    }
    out[i]/=lower[i*size+i];
  }
  return out;
}

export function dot(a:ArrayLike<number>,b:ArrayLike<number>):number {
  if(a.length!==b.length) {
    throw new RangeError('向量大小不一致');
  }
  let sum=0;
  let correction=0;
  for(let i=0;i<a.length;i++) {
    const n=a[i]*b[i]-correction;
    const next=sum+n;
    correction=(next-sum)-n;
    sum=next;
  }
  return sum;
}

export function reconstruct(f:Factor):Float64Array {
  const {size,lower}=f;
  const out=new Float64Array(size*size);
  for(let row=0;row<size;row++) {
    for(let col=0;col<=row;col++) {
      let value=0;
      for(let k=0;k<=col;k++) {
        value+=lower[row*size+k]*lower[col*size+k];
      }
      out[row*size+col]=out[col*size+row]=value;
    }
  }
  return out;
}
